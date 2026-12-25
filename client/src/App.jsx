import { useEffect, useRef, useState } from 'react';
import InterviewPanel from './InterviewPanel.jsx';

const DOC_STARTERS = [
  'Summarize the main points of this document',
  'List key numbers, dates, and deadlines mentioned',
  'Extract the most important policies or requirements',
];
const REPO_STARTERS = [
  'Explain how this repository is structured',
  'Walk through the main entry point and core flow',
  'Locate API routes, configuration, and key logic',
];

function storageKeyFor(userId) {
  return `rag-qa-turns:${userId}`;
}

async function api(path, options = {}, { onUnauthorized } = {}) {
  const res = await fetch('/api' + path, {
    credentials: 'include',
    ...options,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && onUnauthorized) {
    onUnauthorized();
    throw new Error(data.error || 'Session expired, sign in again');
  }
  if (!res.ok) throw new Error(data.error || 'Cannot reach the server');
  return data;
}

function loadTurns(userId) {
  if (!userId) return [];
  try {
    const saved = JSON.parse(localStorage.getItem(storageKeyFor(userId)) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

async function streamAsk(payload, { onStatus, onSources, onMeta, onToken, onDone, onUnauthorized }) {
  const res = await fetch('/api/ask/stream', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.status === 401 && onUnauthorized) {
    onUnauthorized();
    throw new Error('Session expired, sign in again');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Cannot reach the server');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      let event = 'message';
      let dataLine = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      const data = JSON.parse(dataLine);
      if (event === 'status') onStatus?.(data.message);
      else if (event === 'sources') onSources(data);
      else if (event === 'meta') onMeta?.(data);
      else if (event === 'token') onToken(data.token);
      else if (event === 'done') onDone?.(data);
      else if (event === 'error') throw new Error(data.error || 'Streaming failed');
    }
  }
}

function formatBytes(bytes = 0) {
  if (!bytes) return '0 B';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${Math.round(bytes / (1024 ** 2))} MB`;
}

function formatMs(ms = 0) {
  if (!ms) return '0 ms';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`;
}

function fileExt(name = '') {
  const m = name.match(/\.([a-z0-9]+)$/i);
  return m ? m[1].toUpperCase() : 'DOC';
}

function providerLabel(status) {
  if (!status) return 'LLM';
  if (status.provider === 'openai-compat') return 'Cloud API';
  if (status.provider === 'anthropic') return 'Anthropic';
  return 'Ollama';
}

function renderAnswer(text, sources, turnIdx, onCite) {
  return text.split(/(\[\d+\])/g).map((part, i) => {
    const match = part.match(/^\[(\d+)\]$/);
    if (!match) return part;
    const idx = Number(match[1]) - 1;
    if (idx < 0 || idx >= sources.length) return part;
    return (
      <button
        key={i}
        type="button"
        className="cite"
        onClick={() => onCite(turnIdx, idx)}
        aria-label={`Jump to source ${idx + 1}`}
      >
        {match[1]}
      </button>
    );
  });
}

/* Uniform 16x16, 1.5-stroke line icons */
const IconProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
};

const IconLogo = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="15" height="15" rx="3.5" stroke="currentColor" strokeWidth="1.5" />
    <path d="M6.5 2.5v15" stroke="var(--accent)" strokeWidth="1.5" />
    <path d="M9.5 7.5h4.5M9.5 10.5h4.5M9.5 13.5h2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const IconUpload = () => (
  <svg {...IconProps}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);

const IconGitBranch = () => (
  <svg {...IconProps}>
    <line x1="6" y1="3" x2="6" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </svg>
);

const IconLayers = () => (
  <svg {...IconProps}>
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  </svg>
);

const IconTrash = () => (
  <svg {...IconProps}>
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
  </svg>
);

const IconSend = () => (
  <svg {...IconProps}>
    <line x1="12" y1="19" x2="12" y2="5" />
    <polyline points="5 12 12 5 19 12" />
  </svg>
);

const IconArrowRight = () => (
  <svg {...IconProps}>
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
);

const IconClose = () => (
  <svg {...IconProps}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

const IconActivity = () => (
  <svg {...IconProps}>
    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
  </svg>
);

const IconRefresh = () => (
  <svg {...IconProps}>
    <polyline points="23 4 23 10 17 10" />
    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
  </svg>
);

const IconCopy = () => (
  <svg {...IconProps}>
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

const IconCheck = () => (
  <svg {...IconProps}>
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const IconExternal = () => (
  <svg {...IconProps}>
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    <polyline points="15 3 21 3 21 9" />
    <line x1="10" y1="14" x2="21" y2="3" />
  </svg>
);

const IconChevronDown = () => (
  <svg {...IconProps}>
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const IconPanelLeft = () => (
  <svg {...IconProps}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <line x1="9" y1="3" x2="9" y2="21" />
  </svg>
);

const IconFileText = () => (
  <svg {...IconProps}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="8" y1="13" x2="16" y2="13" />
    <line x1="8" y1="17" x2="13" y2="17" />
  </svg>
);

const IconLogOut = () => (
  <svg {...IconProps}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

function AuthScreen({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isRegister = mode === 'register';

  const switchMode = next => {
    setMode(next);
    setError('');
  };

  const handleSubmit = async e => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const data = await api(isRegister ? '/auth/register' : '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isRegister ? { name, email, password } : { email, password }),
      });
      onAuthenticated(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark"><IconLogo /></span>
          <div className="brand-text">
            <h1>Grounded</h1>
            <span className="brand-sub">Docs, Repos &amp; Interviews</span>
          </div>
        </div>

        <div className="source-tabs" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={!isRegister}
            className={`source-tab ${!isRegister ? 'active' : ''}`}
            onClick={() => switchMode('login')}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isRegister}
            className={`source-tab ${isRegister ? 'active' : ''}`}
            onClick={() => switchMode('register')}
          >
            Create account
          </button>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          {isRegister && (
            <label className="field-group">
              <span className="field-label">Name (optional)</span>
              <input
                type="text"
                className="field-input"
                autoComplete="name"
                value={name}
                onChange={e => setName(e.target.value)}
                disabled={submitting}
              />
            </label>
          )}

          <label className="field-group">
            <span className="field-label">Email</span>
            <input
              type="email"
              className="field-input"
              autoComplete="email"
              required
              value={email}
              onChange={e => setEmail(e.target.value)}
              disabled={submitting}
            />
          </label>

          <label className="field-group">
            <span className="field-label">Password</span>
            <input
              type="password"
              className="field-input"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              required
              minLength={isRegister ? 8 : undefined}
              value={password}
              onChange={e => setPassword(e.target.value)}
              disabled={submitting}
            />
            {isRegister && <span className="field-hint">At least 8 characters</span>}
          </label>

          {error && (
            <div className="error-banner auth-error" role="alert">
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn-primary btn-block auth-submit" disabled={submitting}>
            {submitting
              ? isRegister ? 'Creating account' : 'Signing in'
              : isRegister ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <p className="auth-note">
          Each account has an isolated library of uploaded documents and connected repositories
        </p>
      </div>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authState, setAuthState] = useState('checking');
  const [mode, setMode] = useState('ask');
  const [docs, setDocs] = useState([]);
  const [docId, setDocId] = useState('');
  const [sourceTab, setSourceTab] = useState('file');
  const [repoUrl, setRepoUrl] = useState('');
  const [repoBranch, setRepoBranch] = useState('');
  const [repoSubpath, setRepoSubpath] = useState('');
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [activeCite, setActiveCite] = useState('');
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectIdx, setInspectIdx] = useState(null);
  const [copied, setCopied] = useState(false);
  const sourceRefs = useRef({});
  const endRef = useRef(null);
  const fileInputRef = useRef(null);
  const questionInputRef = useRef(null);

  const selectedDoc = docs.find(d => d._id === docId);
  const isRepoSelected = selectedDoc?.sourceType === 'github';
  const uploadedFileCount = docs.filter(d => d.sourceType !== 'github').length;
  const loadedModel = status?.loaded?.[0] || null;
  const inspectedTurn = inspectIdx !== null ? turns[inspectIdx] : [...turns].reverse().find(t => t.meta);
  const starters = isRepoSelected ? REPO_STARTERS : DOC_STARTERS;

  const handleUnauthorized = () => {
    setUser(null);
    setAuthState('signed-out');
    setDocs([]);
    setDocId('');
    setTurns([]);
    setStatus(null);
    setDrawerOpen(false);
    setSidebarOpen(false);
    setInspectIdx(null);
  };

  const authApi = (path, options) => api(path, options, { onUnauthorized: handleUnauthorized });
  const load = async () => setDocs(await authApi('/documents'));
  const loadStatus = async () => {
    try { setStatus(await api('/status')); } catch { setStatus(null); }
  };
  const run = async (label, task) => {
    setBusy(label); setError('');
    try { await task(); } catch (e) { setError(e.message); }
    setBusy('');
  };

  useEffect(() => {
    let active = true;
    api('/auth/me')
      .then(data => {
        if (!active) return;
        setUser(data.user);
        setTurns(loadTurns(data.user.id));
        setAuthState('signed-in');
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setAuthState('signed-out');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (authState !== 'signed-in' || !user) return;
    run('', load);
    loadStatus();
    const timer = setInterval(loadStatus, 15000);
    return () => clearInterval(timer);
  }, [authState, user?.id]);

  useEffect(() => {
    const onKey = e => {
      if (e.key === 'Escape') {
        if (drawerOpen) setDrawerOpen(false);
        else if (sidebarOpen) setSidebarOpen(false);
      } else if (authState === 'signed-in' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        questionInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authState, drawerOpen, sidebarOpen]);

  useEffect(() => {
    if (authState !== 'signed-in' || !user) return;
    try {
      const doneTurns = turns.filter(t => !t.streaming);
      localStorage.setItem(storageKeyFor(user.id), JSON.stringify(doneTurns));
    } catch { /* ignore storage quota errors */ }
  }, [authState, user?.id, turns]);

  useEffect(() => {
    if (turns.length) endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);

  const handleAuthenticated = signedInUser => {
    setUser(signedInUser);
    setTurns(loadTurns(signedInUser.id));
    setError('');
    setDocId('');
    setInspectIdx(null);
    setAuthState('signed-in');
  };

  const handleLogout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch { /* ignore network errors during logout */ }
    setError('');
    setBusy('');
    handleUnauthorized();
  };

  const selectScope = id => {
    setDocId(id);
    setSidebarOpen(false);
  };

  const jumpToSource = (turnIdx, srcIdx) => {
    const key = `${turnIdx}-${srcIdx}`;
    const el = sourceRefs.current[key];
    setActiveCite(key);
    if (el) {
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    setTimeout(() => setActiveCite(curr => (curr === key ? '' : curr)), 2000);
  };

  const clearChat = () => {
    setTurns([]);
    setError('');
    setActiveCite('');
    setInspectIdx(null);
    if (user) {
      try { localStorage.removeItem(storageKeyFor(user.id)); } catch { /* ignore */ }
    }
  };

  const openInspector = idx => {
    setInspectIdx(idx);
    setDrawerOpen(true);
    loadStatus();
  };

  const copyPrompt = async text => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* ignore clipboard errors */ }
  };

  const uploadFile = file => {
    if (!file || busy) return;
    const body = new FormData();
    body.append('file', file);
    run('Indexing document', async () => {
      await authApi('/documents', { method: 'POST', body });
      await load();
    }).then(() => { if (fileInputRef.current) fileInputRef.current.value = ''; });
  };

  const onFileChange = e => uploadFile(e.target.files?.[0]);

  const onDrop = e => {
    e.preventDefault();
    setDragging(false);
    uploadFile(e.dataTransfer.files?.[0]);
  };

  const connectRepo = e => {
    e.preventDefault();
    if (!repoUrl.trim() || busy) return;
    run('Connecting repository', async () => {
      const added = await authApi('/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: repoUrl.trim(),
          branch: repoBranch.trim(),
          subpath: repoSubpath.trim(),
        }),
      });
      setRepoUrl('');
      setRepoBranch('');
      setRepoSubpath('');
      await load();
      if (added?._id) {
        setDocId(added._id);
        setSidebarOpen(false);
      }
    });
  };

  const remove = id => run('Removing item', async () => {
    await authApi('/documents/' + id, { method: 'DELETE' });
    if (docId === id) setDocId('');
    await load();
  });

  const submitQuestion = raw => {
    const q = raw.trim();
    if (!q || busy) return;
    const turnIdx = turns.length;
    setQuestion('');
    setBusy(isRepoSelected ? 'Fetching file tree' : 'Reading sources');
    setError('');
    setTurns(t => [...t, { question: q, answer: '', sources: [], streaming: true }]);

    streamAsk(
      { question: q, docId },
      {
        onUnauthorized: handleUnauthorized,
        onStatus: msg => {
          if (msg) setBusy(msg.replace(/…$/, '').replace(/\.$/, ''));
        },
        onSources: sources => {
          setBusy(sources.length ? 'Writing answer' : '');
          setTurns(t => t.map((item, i) => (i === turnIdx ? { ...item, sources } : item)));
        },
        onMeta: meta => {
          setTurns(t => t.map((item, i) => (i === turnIdx ? { ...item, meta } : item)));
        },
        onToken: token => {
          setTurns(t => t.map((item, i) => (i === turnIdx ? { ...item, answer: item.answer + token } : item)));
        },
        onDone: stats => {
          setTurns(t => t.map((item, i) => (i === turnIdx ? { ...item, stats, streaming: false } : item)));
        },
      }
    )
      .then(() => {
        setTurns(t => t.map((item, i) => (i === turnIdx ? { ...item, streaming: false } : item)));
        loadStatus();
      })
      .catch(err => {
        setError(err.message);
        setTurns(t => t.filter((item, i) => i !== turnIdx || item.answer));
      })
      .finally(() => setBusy(''));
  };

  const ask = e => {
    e.preventDefault();
    submitQuestion(question);
  };

  if (authState === 'checking') {
    return (
      <div className="auth-page">
        <span className="meta-text">Loading</span>
      </div>
    );
  }

  if (authState !== 'signed-in' || !user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const modelStatusClass = status?.online
    ? (status.provider === 'ollama' ? (loadedModel ? 'is-ok' : 'is-idle') : 'is-ok')
    : 'is-offline';

  const modelStatusText = !status
    ? 'Checking model'
    : status.online
      ? status.provider === 'ollama'
        ? `${status.configuredModel} · ${loadedModel ? 'Loaded' : 'Idle'}`
        : status.configuredModel
      : `${providerLabel(status)} ${status.provider === 'ollama' ? 'offline' : 'key missing'}`;

  return (
    <div className="layout">
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="Source library">
        <div className="brand-row">
          <div className="brand">
            <span className="brand-mark"><IconLogo /></span>
            <div className="brand-text">
              <h1>Grounded</h1>
              <span className="brand-sub">Docs, Repos &amp; Interviews</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn sidebar-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close library"
          >
            <IconClose />
          </button>
        </div>

        <div className="ingest-panel">
          <div className="source-tabs" role="tablist" aria-label="Add source">
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'file'}
              className={`source-tab ${sourceTab === 'file' ? 'active' : ''}`}
              onClick={() => setSourceTab('file')}
            >
              <IconUpload />
              <span>Upload</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'github'}
              className={`source-tab ${sourceTab === 'github' ? 'active' : ''}`}
              onClick={() => setSourceTab('github')}
            >
              <IconGitBranch />
              <span>GitHub</span>
            </button>
          </div>

          {sourceTab === 'file' ? (
            <label
              className={`dropzone ${dragging ? 'dragging' : ''} ${busy ? 'disabled' : ''}`}
              onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.txt,.md"
                onChange={onFileChange}
                disabled={!!busy}
              />
              <span className="dropzone-icon"><IconUpload /></span>
              <span className="dropzone-title">Drop file or browse</span>
              <span className="dropzone-hint">PDF, TXT, MD up to 10 MB</span>
            </label>
          ) : (
            <form className="gh-form" onSubmit={connectRepo}>
              <input
                type="text"
                className="field-input"
                aria-label="GitHub repository URL"
                placeholder="github.com/owner/repo"
                value={repoUrl}
                onChange={e => setRepoUrl(e.target.value)}
                disabled={!!busy}
              />
              <div className="gh-row">
                <input
                  type="text"
                  className="field-input"
                  aria-label="Branch (optional)"
                  placeholder="Branch"
                  value={repoBranch}
                  onChange={e => setRepoBranch(e.target.value)}
                  disabled={!!busy}
                />
                <input
                  type="text"
                  className="field-input"
                  aria-label="Subpath (optional)"
                  placeholder="Subpath"
                  value={repoSubpath}
                  onChange={e => setRepoSubpath(e.target.value)}
                  disabled={!!busy}
                />
              </div>
              <button type="submit" className="btn-primary btn-block" disabled={!!busy || !repoUrl.trim()}>
                Connect repository
              </button>
              <span className="gh-hint">Reads via GitHub API, no cloning</span>
            </form>
          )}
        </div>

        <nav className="sidebar-section" aria-label="Library">
          <div className="section-label">
            <span>Library</span>
            <span className="count-meta">{docs.length}</span>
          </div>

          <button
            type="button"
            className={`scope-btn ${docId ? '' : 'active'}`}
            onClick={() => selectScope('')}
          >
            <span className="nav-icon"><IconLayers /></span>
            <span className="scope-name">All uploaded files</span>
            <span className="scope-count">{uploadedFileCount}</span>
          </button>

          <div className="doc-list">
            {docs.map(d => {
              const isRepo = d.sourceType === 'github';
              const ext = isRepo ? 'repo' : fileExt(d.name);
              const active = docId === d._id;
              return (
                <div className={`doc-item ${active ? 'active' : ''}`} key={d._id}>
                  <button type="button" className="doc-select" onClick={() => selectScope(d._id)}>
                    <span className="nav-icon">
                      {isRepo ? <IconGitBranch /> : <IconFileText />}
                    </span>
                    <span className="doc-meta">
                      <span className="doc-name" title={d.name}>{d.name}</span>
                      <span className="doc-sub">
                        {isRepo ? (
                          <>
                            <span className="live-dot" aria-hidden="true" />
                            <span>{d.fileCount || 0} files · {d.branch || 'main'}</span>
                          </>
                        ) : (
                          <span>{ext} · {d.chunks} chunk{d.chunks === 1 ? '' : 's'}</span>
                        )}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="doc-delete"
                    aria-label={'Delete ' + d.name}
                    title={isRepo ? 'Disconnect repository' : 'Delete document'}
                    onClick={() => remove(d._id)}
                    disabled={!!busy}
                  >
                    <IconTrash />
                  </button>
                </div>
              );
            })}
            {docs.length === 0 && (
              <p className="lib-empty">Upload a file or connect a public GitHub repo</p>
            )}
          </div>
        </nav>

        <div className="sidebar-footer">
          {busy ? (
            <div className="footer-status" role="status">
              <span className="status-dot is-busy" aria-hidden="true" />
              <span className="status-text">{busy}</span>
            </div>
          ) : (
            <div className="account-row">
              <div className="account-meta">
                <span className="account-name" title={user.email}>{user.name || user.email}</span>
                {user.name && <span className="account-email" title={user.email}>{user.email}</span>}
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={handleLogout}
                title="Sign out"
                aria-label="Sign out"
              >
                <IconLogOut />
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open library"
              aria-expanded={sidebarOpen}
            >
              <IconPanelLeft />
            </button>
            <div className="topbar-scope">
              <span className="topbar-label">{isRepoSelected ? 'Repository' : 'Scope'}</span>
              <span className="topbar-sep" aria-hidden="true">/</span>
              <span className="scope-value" title={selectedDoc ? selectedDoc.name : 'All uploaded files'}>
                {selectedDoc
                  ? isRepoSelected
                    ? `${selectedDoc.name} (${selectedDoc.branch})`
                    : selectedDoc.name
                  : `All uploaded files (${uploadedFileCount})`}
              </span>
            </div>
          </div>

          <div className="topbar-actions">
            <div className="source-tabs topbar-mode" role="tablist" aria-label="Workspace mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'ask'}
                className={`source-tab ${mode === 'ask' ? 'active' : ''}`}
                onClick={() => setMode('ask')}
              >
                Ask
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'interview'}
                className={`source-tab ${mode === 'interview' ? 'active' : ''}`}
                onClick={() => setMode('interview')}
              >
                Interview
              </button>
            </div>
            <button
              type="button"
              className={`model-btn ${modelStatusClass}`}
              onClick={() => openInspector(null)}
              title="Open pipeline inspector"
            >
              <span className="status-dot" aria-hidden="true" />
              <span className="model-btn-text">{modelStatusText}</span>
            </button>
            {mode === 'ask' && turns.length > 0 && (
              <button type="button" className="btn-secondary" onClick={clearChat} disabled={!!busy}>
                Clear
              </button>
            )}
          </div>
        </header>

        {mode === 'interview' ? (
          <InterviewPanel
            selectedDoc={selectedDoc}
            isRepoSelected={isRepoSelected}
            uploadedFileCount={uploadedFileCount}
            authApi={authApi}
            busy={busy}
            setBusy={setBusy}
            setError={setError}
            error={error}
            IconExternal={IconExternal}
            IconChevronDown={IconChevronDown}
            IconArrowRight={IconArrowRight}
            IconClose={IconClose}
          />
        ) : (
        <>
        <main className="chat">
          <div className="chat-inner">
            {!turns.length && (
              <section className="hero">
                <p className="hero-kicker">
                  {isRepoSelected ? `${selectedDoc.fileCount || 0} indexed code paths · ${selectedDoc.branch || 'main'}` : `${uploadedFileCount} uploaded document${uploadedFileCount === 1 ? '' : 's'}`}
                </p>
                <h2>
                  {isRepoSelected
                    ? `Query ${selectedDoc.name} with line citations`
                    : 'Search your documents with citations'}
                </h2>
                <p className="hero-sub">
                  {isRepoSelected
                    ? 'Reads files live from GitHub without cloning and links each claim to exact source lines using '
                    : 'Streams answers grounded in your indexed passages and links each claim to its source with '}
                  <span className="cite-demo">1</span> markers.
                </p>

                <div className="starters">
                  {starters.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      className="starter-row"
                      disabled={!!busy || (!isRepoSelected && !uploadedFileCount)}
                      onClick={() => submitQuestion(prompt)}
                    >
                      <span>{prompt}</span>
                      <span className="starter-arrow"><IconArrowRight /></span>
                    </button>
                  ))}
                </div>

                {!isRepoSelected && !uploadedFileCount && (
                  <p className="hero-note">Add a PDF, TXT, or MD file, or connect a public GitHub repo in the library</p>
                )}
              </section>
            )}

            {turns.map((t, i) => (
              <article className="turn" key={i}>
                <div className="q-row">
                  <div className="q-bubble">{t.question}</div>
                </div>

                <div className="a-block">
                  <div className="a-header">
                    <span className="a-label">Answer</span>
                    {t.streaming && <span className="meta-text">Streaming</span>}
                    {!t.streaming && (t.stats || t.meta) && (
                      <div className="a-meta-right">
                        {t.stats?.shortCircuited && (
                          <span className="meta-text">Skipped LLM</span>
                        )}
                        {!t.stats?.shortCircuited && t.stats?.tokensPerSec != null && (
                          <span className="meta-text">{t.stats.tokensPerSec} tok/s</span>
                        )}
                        {!t.stats?.shortCircuited && t.stats?.totalMs > 0 && (
                          <span className="meta-text">{formatMs(t.stats.totalMs)}</span>
                        )}
                        <button
                          type="button"
                          className="inspect-btn"
                          onClick={() => openInspector(i)}
                        >
                          <IconActivity />
                          <span>Inspect</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <p className="answer">
                    {renderAnswer(t.answer, t.sources, i, jumpToSource)}
                    {t.streaming && <span className="cursor" aria-hidden="true" />}
                  </p>

                  {t.sources.length > 0 && (
                    <div className="sources">
                      <div className="sources-head">
                        <span>
                          {t.sources.length} {t.sources[0]?.isCode ? 'file' : 'source passage'}{t.sources.length === 1 ? '' : 's'}
                        </span>
                        <span className="sources-origin">
                          {t.sources[0]?.isCode ? 'Live from GitHub' : 'Vector match'}
                        </span>
                      </div>
                      <div className="sources-list">
                        {t.sources.map((s, n) => {
                          const key = `${i}-${n}`;
                          const pct = Math.max(0, Math.min(100, Math.round(s.score * 100)));
                          return (
                            <details
                              key={n}
                              ref={el => { sourceRefs.current[key] = el; }}
                              className={`source-card ${activeCite === key ? 'highlight' : ''}`}
                            >
                              <summary>
                                <span className="source-num">{n + 1}</span>
                                <span className="source-name" title={s.name}>{s.name}</span>
                                {s.page ? <span className="anchor-tag">p. {s.page}</span> : null}
                                {s.isCode && s.endLine ? (
                                  <span className="anchor-tag">L{s.startLine || 1}–{s.endLine}</span>
                                ) : null}
                                <span className="source-right">
                                  {s.isCode ? (
                                    s.url ? (
                                      <a
                                        href={s.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="gh-link"
                                        onClick={e => e.stopPropagation()}
                                      >
                                        <span>GitHub</span>
                                        <IconExternal />
                                      </a>
                                    ) : (
                                      <span className="meta-text">Live</span>
                                    )
                                  ) : (
                                    <span className="score-wrap" title={`Cosine similarity: ${s.score.toFixed(2)}`}>
                                      <span className="score-bar">
                                        <span className="score-fill" style={{ width: `${pct}%` }} />
                                      </span>
                                      <span className="score-text">{pct}%</span>
                                    </span>
                                  )}
                                  <span className="source-chevron" aria-hidden="true"><IconChevronDown /></span>
                                </span>
                              </summary>
                              {s.isCode ? (
                                <pre className="source-code"><code>{s.text}</code></pre>
                              ) : (
                                <p className="source-text">{s.text}</p>
                              )}
                            </details>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </article>
            ))}

            <div ref={endRef} />
          </div>
        </main>

        <div className="composer-wrap">
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <button type="button" className="icon-close" onClick={() => setError('')} aria-label="Dismiss error">
                <IconClose />
              </button>
            </div>
          )}
          <form className="composer" onSubmit={ask}>
            <input
              ref={questionInputRef}
              aria-label="Question"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              placeholder={selectedDoc ? `Ask about ${selectedDoc.name}` : 'Ask a question'}
              disabled={!!busy}
            />
            <button
              type="submit"
              className="send-btn"
              disabled={!!busy || !question.trim()}
              aria-label="Ask question"
            >
              {busy ? <span className="spinner" /> : <IconSend />}
            </button>
          </form>
        </div>
        </>
        )}
      </div>

      {drawerOpen && (
        <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)}>
          <aside className="drawer" onClick={e => e.stopPropagation()} aria-label="Pipeline Inspector">
            <div className="drawer-head">
              <div className="drawer-title">
                <IconActivity />
                <h3>Pipeline inspector</h3>
              </div>
              <div className="drawer-head-actions">
                <button type="button" className="icon-btn" onClick={loadStatus} title="Refresh status" aria-label="Refresh status">
                  <IconRefresh />
                </button>
                <button type="button" className="icon-btn" onClick={() => setDrawerOpen(false)} aria-label="Close inspector">
                  <IconClose />
                </button>
              </div>
            </div>

            <div className="drawer-body">
              <section className="insp-section">
                <div className="insp-label">Model and runtime</div>
                <div className="kv-grid">
                  <div className="kv-card">
                    <span>{providerLabel(status)}</span>
                    <strong className={status?.online ? 'ok-text' : 'err-text'}>
                      {status?.online ? 'Ready' : status?.provider === 'ollama' ? 'Offline' : 'Missing key'}
                    </strong>
                  </div>
                  <div className="kv-card">
                    <span>Database</span>
                    <strong className={status?.db === 'connected' ? 'ok-text' : 'err-text'}>
                      {status?.db === 'connected' ? 'Connected' : 'Disconnected'}
                    </strong>
                  </div>
                  <div className="kv-card">
                    <span>Doc retrieval</span>
                    <strong>{status?.retrievalMode === 'atlas-vector-search' ? '$vectorSearch' : 'Local cosine'}</strong>
                  </div>
                  <div className="kv-card">
                    <span>GitHub limit</span>
                    <strong>{status?.githubTokenConfigured ? '5,000/hr' : '60/hr'}</strong>
                  </div>
                </div>

                {loadedModel ? (
                  <div className="loaded-card">
                    <div className="loaded-head">
                      <strong>{loadedModel.name}</strong>
                      <span className="anchor-tag">{loadedModel.sizeVramBytes > 0 ? 'GPU' : 'CPU'}</span>
                    </div>
                    <div className="loaded-grid">
                      <span>Memory</span><span>{formatBytes(loadedModel.sizeBytes)}</span>
                      <span>Params</span><span>{loadedModel.params || '—'}</span>
                      <span>Quant</span><span>{loadedModel.quantization || '—'}</span>
                      <span>Context</span><span>{loadedModel.contextLength ?? '—'} tokens</span>
                      <span>Runner</span><span>{loadedModel.runner || '—'}</span>
                      <span>Unloads</span><span>{loadedModel.expiresAt ? new Date(loadedModel.expiresAt).toLocaleTimeString() : '—'}</span>
                    </div>
                  </div>
                ) : (
                  <p className="insp-muted">
                    {status?.provider === 'openai-compat'
                      ? status.online
                        ? `Using cloud model ${status.configuredModel} via ${status.baseUrl}`
                        : status.hint || 'Set LLM_API_KEY in server/.env to enable cloud answers'
                      : status?.provider === 'anthropic'
                        ? status.online
                          ? `Using Anthropic model ${status.configuredModel}`
                          : status.hint || 'Set ANTHROPIC_API_KEY in server/.env to enable Claude'
                        : status?.online
                          ? `${status.configuredModel} is currently idle and unloaded from memory`
                          : 'Cannot reach Ollama on http://127.0.0.1:11434'}
                  </p>
                )}

                {status?.installed?.length > 0 && (
                  <div className="installed-list">
                    <span className="insp-sublabel">Installed models</span>
                    <div className="installed-items">
                      {status.installed.map(m => (
                        <span className="anchor-tag" key={m.name}>{m.name} ({formatBytes(m.sizeBytes)})</span>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              <section className="insp-section">
                <div className="insp-label-row">
                  <span className="insp-label">
                    {inspectedTurn ? 'Selected query telemetry' : 'Query telemetry'}
                  </span>
                  {inspectedTurn?.meta?.prompt && (
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      onClick={() => copyPrompt(`SYSTEM:\n${inspectedTurn.meta.system}\n\nUSER:\n${inspectedTurn.meta.prompt}`)}
                    >
                      {copied ? <IconCheck /> : <IconCopy />}
                      <span>{copied ? 'Copied' : 'Copy prompt'}</span>
                    </button>
                  )}
                </div>

                {!inspectedTurn?.meta ? (
                  <p className="insp-muted">
                    Ask a question to inspect token speed, latency, and the exact prompt sent to {providerLabel(status)}.
                  </p>
                ) : (
                  <>
                    <div className="kv-grid">
                      <div className="kv-card">
                        <span>Speed</span>
                        <strong>{inspectedTurn.stats?.tokensPerSec != null ? `${inspectedTurn.stats.tokensPerSec} tok/s` : '—'}</strong>
                      </div>
                      <div className="kv-card">
                        <span>Total time</span>
                        <strong>{inspectedTurn.stats?.totalMs ? formatMs(inspectedTurn.stats.totalMs) : '—'}</strong>
                      </div>
                      <div className="kv-card">
                        <span>Prompt tokens</span>
                        <strong>{inspectedTurn.stats?.promptTokens ?? 0}</strong>
                      </div>
                      <div className="kv-card">
                        <span>Output tokens</span>
                        <strong>{inspectedTurn.stats?.evalTokens ?? 0}</strong>
                      </div>
                    </div>

                    <div className="prompt-block">
                      <div className="prompt-title">System prompt</div>
                      <pre>{inspectedTurn.meta.system}</pre>
                    </div>
                    <div className="prompt-block">
                      <div className="prompt-title">User prompt sent to {inspectedTurn.meta.model}</div>
                      <pre>{inspectedTurn.meta.prompt}</pre>
                    </div>
                  </>
                )}
              </section>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
