import { useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'rag-qa-turns';
const DOC_STARTERS = [
  'Summarize the main points of this document.',
  'What key numbers, dates, or deadlines are mentioned?',
  'List the most important skills, policies, or requirements.',
];
const REPO_STARTERS = [
  'What does this repository do and how is it structured?',
  'Walk me through the main entry point and core flow.',
  'Where are the API routes, config, or key logic defined?',
];

async function api(path, options) {
  const res = await fetch('/api' + path, options);
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Cannot reach the server. Is it running?');
  return data;
}

function loadTurns() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

async function streamAsk(payload, { onStatus, onSources, onMeta, onToken, onDone }) {
  const res = await fetch('/api/ask/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Cannot reach the server. Is it running?');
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
      else if (event === 'error') throw new Error(data.error || 'Streaming failed.');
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
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms} ms`;
}

function fileExt(name = '') {
  const m = name.match(/\.([a-z0-9]+)$/i);
  return m ? m[1].toUpperCase() : 'DOC';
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

/* Crisp inline SVG icons */
const IconLogo = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
    <path d="m9 15 2 2 4-4" />
  </svg>
);
const IconUpload = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);
const IconLayers = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  </svg>
);
const IconTrash = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
  </svg>
);
const IconSend = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="19" x2="12" y2="5" />
    <polyline points="5 12 12 5 19 12" />
  </svg>
);
const IconSpark = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z" />
  </svg>
);
const IconClose = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);
const IconActivity = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
  </svg>
);
const IconRefresh = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="23 4 23 10 17 10" />
    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
  </svg>
);
const IconCopy = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

function providerLabel(status) {
  if (!status) return 'LLM';
  if (status.provider === 'openai-compat') return 'Cloud API';
  if (status.provider === 'anthropic') return 'Anthropic';
  return 'Ollama';
}

const IconGitHub = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 .5a12 12 0 0 0-3.79 23.4c.6.1.82-.26.82-.58v-2.03c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.1-.75.08-.73.08-.73 1.21.08 1.85 1.24 1.85 1.24 1.08 1.85 2.83 1.32 3.52 1.01.11-.78.42-1.32.76-1.62-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.69.83.57A12 12 0 0 0 12 .5z" />
  </svg>
);

const IconExternal = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    <polyline points="15 3 21 3 21 9" />
    <line x1="10" y1="14" x2="21" y2="3" />
  </svg>
);

export default function App() {
  const [docs, setDocs] = useState([]);
  const [docId, setDocId] = useState('');
  const [sourceTab, setSourceTab] = useState('file');
  const [repoUrl, setRepoUrl] = useState('');
  const [repoBranch, setRepoBranch] = useState('');
  const [repoSubpath, setRepoSubpath] = useState('');
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState(loadTurns);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [activeCite, setActiveCite] = useState('');
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectIdx, setInspectIdx] = useState(null);
  const [copied, setCopied] = useState(false);
  const sourceRefs = useRef({});
  const endRef = useRef(null);
  const fileInputRef = useRef(null);

  const selectedDoc = docs.find(d => d._id === docId);
  const isRepoSelected = selectedDoc?.sourceType === 'github';
  const uploadedFileCount = docs.filter(d => d.sourceType !== 'github').length;
  const loadedModel = status?.loaded?.[0] || null;
  const inspectedTurn = inspectIdx !== null ? turns[inspectIdx] : [...turns].reverse().find(t => t.meta);
  const starters = isRepoSelected ? REPO_STARTERS : DOC_STARTERS;
  const readyLabel = status?.configuredModel ? `Ready · ${status.configuredModel}` : 'Ready';

  const load = async () => setDocs(await api('/documents'));
  const loadStatus = async () => {
    try { setStatus(await api('/status')); } catch { setStatus(null); }
  };
  const run = async (label, task) => {
    setBusy(label); setError('');
    try { await task(); } catch (e) { setError(e.message); }
    setBusy('');
  };

  useEffect(() => {
    run('', load);
    loadStatus();
    const timer = setInterval(loadStatus, 15000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = e => { if (e.key === 'Escape') setDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  useEffect(() => {
    try {
      const doneTurns = turns.filter(t => !t.streaming);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(doneTurns));
    } catch { /* ignore storage quota errors */ }
  }, [turns]);

  useEffect(() => {
    if (turns.length) endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);

  const jumpToSource = (turnIdx, srcIdx) => {
    const key = `${turnIdx}-${srcIdx}`;
    const el = sourceRefs.current[key];
    setActiveCite(key);
    if (el) {
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    setTimeout(() => setActiveCite(curr => (curr === key ? '' : curr)), 1800);
  };

  const clearChat = () => {
    setTurns([]);
    setError('');
    setActiveCite('');
    setInspectIdx(null);
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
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
    run('Indexing your document…', async () => {
      await api('/documents', { method: 'POST', body });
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
    run('Connecting GitHub repo…', async () => {
      const added = await api('/github', {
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
      if (added?._id) setDocId(added._id);
    });
  };

  const remove = id => run('Removing item…', async () => {
    await api('/documents/' + id, { method: 'DELETE' });
    if (docId === id) setDocId('');
    await load();
  });

  const submitQuestion = raw => {
    const q = raw.trim();
    if (!q || busy) return;
    const turnIdx = turns.length;
    setQuestion('');
    setBusy(isRepoSelected ? 'Fetching repo file tree…' : 'Reading sources…');
    setError('');
    setTurns(t => [...t, { question: q, answer: '', sources: [], streaming: true }]);

    streamAsk(
      { question: q, docId },
      {
        onStatus: msg => {
          if (msg) setBusy(msg);
        },
        onSources: sources => {
          setBusy(sources.length ? 'Writing answer…' : '');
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

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><IconLogo /></div>
          <div>
            <h1>SourceQuery</h1>
            <span className="brand-sub">Docs &amp; GitHub · RAG · Cloud LLM</span>
          </div>
        </div>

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
            <IconGitHub />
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
            <span className="dropzone-title">Drop file or click to upload</span>
            <span className="dropzone-hint">PDF, TXT or MD · Max 10 MB</span>
          </label>
        ) : (
          <form className="gh-form" onSubmit={connectRepo}>
            <input
              type="text"
              className="gh-input"
              aria-label="GitHub repository URL"
              placeholder="github.com/owner/repo"
              value={repoUrl}
              onChange={e => setRepoUrl(e.target.value)}
              disabled={!!busy}
            />
            <div className="gh-row">
              <input
                type="text"
                className="gh-input gh-input-sm"
                aria-label="Branch (optional)"
                placeholder="Branch (opt.)"
                value={repoBranch}
                onChange={e => setRepoBranch(e.target.value)}
                disabled={!!busy}
              />
              <input
                type="text"
                className="gh-input gh-input-sm"
                aria-label="Subpath (optional)"
                placeholder="Folder (opt.)"
                value={repoSubpath}
                onChange={e => setRepoSubpath(e.target.value)}
                disabled={!!busy}
              />
            </div>
            <button type="submit" className="gh-submit" disabled={!!busy || !repoUrl.trim()}>
              <IconGitHub />
              <span>Connect Repo</span>
            </button>
            <span className="gh-hint">Live via GitHub API · No cloning or indexing</span>
          </form>
        )}

        <div className="sidebar-section">
          <div className="section-label">
            <span>Library</span>
            <span className="count-pill">{docs.length}</span>
          </div>

          <button
            type="button"
            className={`scope-btn ${docId ? '' : 'active'}`}
            onClick={() => setDocId('')}
          >
            <IconLayers />
            <span className="scope-name">All uploaded files</span>
          </button>

          <div className="doc-list">
            {docs.map(d => {
              const isRepo = d.sourceType === 'github';
              const ext = isRepo ? 'REPO' : fileExt(d.name);
              const active = docId === d._id;
              return (
                <div className={`doc-item ${active ? 'active' : ''}`} key={d._id}>
                  <button type="button" className="doc-select" onClick={() => setDocId(d._id)}>
                    <span className={`ext-badge ext-${ext.toLowerCase()}`}>{ext}</span>
                    <span className="doc-meta">
                      <span className="doc-name" title={d.name}>{d.name}</span>
                      <span className="doc-chunks">
                        {isRepo
                          ? `${d.fileCount || 0} files · ${d.branch || 'main'}`
                          : `${d.chunks} chunk${d.chunks === 1 ? '' : 's'}`}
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
              <p className="lib-empty">Upload a document or connect a public GitHub repo above.</p>
            )}
          </div>
        </div>

        <div className="sidebar-footer">
          <span className={`status-dot ${busy ? 'working' : ''}`} />
          <span className="status-text" role="status">{busy || readyLabel}</span>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-scope">
            <span className="topbar-label">{isRepoSelected ? 'Reading repo' : 'Searching'}</span>
            <span className="scope-chip">
              {selectedDoc
                ? isRepoSelected
                  ? `${selectedDoc.name} (${selectedDoc.branch})`
                  : selectedDoc.name
                : `All uploaded files (${uploadedFileCount})`}
            </span>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className={`model-pill ${status?.online ? (status.provider === 'ollama' ? (loadedModel ? 'loaded' : 'idle') : 'loaded') : 'offline'}`}
              onClick={() => openInspector(null)}
              title="Open Pipeline & Model Inspector"
            >
              <span className="model-dot" />
              <span>
                {!status
                  ? 'Checking model…'
                  : status.online
                    ? status.provider === 'ollama'
                      ? `${status.configuredModel} · ${loadedModel ? 'Loaded' : 'Idle'}`
                      : `${status.configuredModel} · Ready`
                    : `${providerLabel(status)} ${status.provider === 'ollama' ? 'offline' : 'key missing'}`}
              </span>
            </button>
            {turns.length > 0 && (
              <button type="button" className="ghost-btn" onClick={clearChat} disabled={!!busy}>
                <IconTrash />
                <span>Clear chat</span>
              </button>
            )}
          </div>
        </header>

        <main className="chat">
          <div className="chat-inner">
            {!turns.length && (
              <section className="hero">
                <div className="hero-icon">{isRepoSelected ? <IconGitHub /> : <IconSpark />}</div>
                <h2>{isRepoSelected ? `Ask anything about ${selectedDoc.name}` : 'Ask anything across your documents'}</h2>
                <p>
                  {isRepoSelected
                    ? 'Reads the latest files live from GitHub with zero cloning or local indexing, with clickable '
                    : 'Every answer streams live and links back to the exact source passages with clickable '}
                  <span className="cite-demo">1</span> citations.
                </p>
                <div className="starters">
                  {starters.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      className="starter-chip"
                      disabled={!!busy || (!isRepoSelected && !uploadedFileCount)}
                      onClick={() => submitQuestion(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
                {!isRepoSelected && !uploadedFileCount && (
                  <p className="hero-note">Upload a PDF, TXT, or MD file—or connect a public GitHub repo—on the left to start.</p>
                )}
              </section>
            )}

            {turns.map((t, i) => (
              <article className="turn" key={i}>
                <div className="q-row">
                  <div className="q-bubble">{t.question}</div>
                </div>

                <div className="a-card">
                  <div className="a-header">
                    <span className="a-avatar"><IconSpark /></span>
                    <span className="a-label">Answer</span>
                    {t.streaming && <span className="streaming-pill">Streaming…</span>}
                    {!t.streaming && (t.stats || t.meta) && (
                      <div className="a-meta-right">
                        {t.stats?.shortCircuited && (
                          <span className="stat-chip">Skipped LLM</span>
                        )}
                        {!t.stats?.shortCircuited && t.stats?.tokensPerSec != null && (
                          <span className="stat-chip">{t.stats.tokensPerSec} tok/s</span>
                        )}
                        {!t.stats?.shortCircuited && t.stats?.totalMs > 0 && (
                          <span className="stat-chip">{formatMs(t.stats.totalMs)}</span>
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
                      <div className="sources-title">
                        {t.sources.length} {t.sources[0]?.isCode ? 'file' : 'source passage'}{t.sources.length === 1 ? '' : 's'} {t.sources[0]?.isCode ? 'read live from GitHub' : 'retrieved'}
                      </div>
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
                              {s.page ? <span className="page-pill">p. {s.page}</span> : null}
                              {s.isCode && s.endLine ? (
                                <span className="page-pill">L{s.startLine || 1}–{s.endLine}</span>
                              ) : null}
                              {s.isCode ? (
                                s.url ? (
                                  <a
                                    href={s.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="gh-link-pill"
                                    onClick={e => e.stopPropagation()}
                                  >
                                    <span>GitHub</span>
                                    <IconExternal />
                                  </a>
                                ) : (
                                  <span className="live-pill">LIVE</span>
                                )
                              ) : (
                                <span className="score-wrap" title={`Cosine similarity: ${s.score.toFixed(2)}`}>
                                  <span className="score-bar">
                                    <span className="score-fill" style={{ width: `${pct}%` }} />
                                  </span>
                                  <span className="score-text">{pct}%</span>
                                </span>
                              )}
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
              aria-label="Question"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              placeholder={selectedDoc ? `Ask about ${selectedDoc.name}…` : 'Ask a question about your documents…'}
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
      </div>

      {drawerOpen && (
        <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)}>
          <aside className="drawer" onClick={e => e.stopPropagation()} aria-label="Pipeline Inspector">
            <div className="drawer-head">
              <div className="drawer-title">
                <IconActivity />
                <h3>Pipeline Inspector</h3>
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
                <div className="insp-label">Model &amp; Runtime</div>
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
                    <span>GitHub token</span>
                    <strong>{status?.githubTokenConfigured ? 'Set (5k/hr)' : 'Public (60/hr)'}</strong>
                  </div>
                </div>

                {loadedModel ? (
                  <div className="loaded-card">
                    <div className="loaded-head">
                      <strong>{loadedModel.name}</strong>
                      <span className="compute-pill">{loadedModel.sizeVramBytes > 0 ? 'GPU' : 'CPU'}</span>
                    </div>
                    <div className="loaded-grid">
                      <span>RAM</span><span>{formatBytes(loadedModel.sizeBytes)}</span>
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
                        ? `Using cloud model ${status.configuredModel} via ${status.baseUrl}. Zero local CPU/RAM used.`
                        : status.hint || 'Set LLM_API_KEY in server/.env to enable cloud answers.'
                      : status?.provider === 'anthropic'
                        ? status.online
                          ? `Using Anthropic model ${status.configuredModel}.`
                          : status.hint || 'Set ANTHROPIC_API_KEY in server/.env to enable Claude.'
                        : status?.online
                          ? `${status.configuredModel} is currently idle (unloaded from RAM). Ask a question to load it.`
                          : 'Cannot reach Ollama on http://127.0.0.1:11434.'}
                  </p>
                )}

                {status?.installed?.length > 0 && (
                  <div className="installed-list">
                    <span className="insp-sublabel">Installed models:</span>
                    {status.installed.map(m => (
                      <span className="installed-chip" key={m.name}>{m.name} ({formatBytes(m.sizeBytes)})</span>
                    ))}
                  </div>
                )}
              </section>

              <section className="insp-section">
                <div className="insp-label-row">
                  <span className="insp-label">
                    {inspectedTurn ? 'Selected Query Telemetry' : 'Query Telemetry'}
                  </span>
                  {inspectedTurn?.meta?.prompt && (
                    <button
                      type="button"
                      className="copy-btn"
                      onClick={() => copyPrompt(`SYSTEM:\n${inspectedTurn.meta.system}\n\nUSER:\n${inspectedTurn.meta.prompt}`)}
                    >
                      <IconCopy />
                      <span>{copied ? 'Copied' : 'Copy prompt'}</span>
                    </button>
                  )}
                </div>

                {!inspectedTurn?.meta ? (
                  <p className="insp-muted">Ask a question to inspect token speed, latency, and the exact prompt sent to Ollama.</p>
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
