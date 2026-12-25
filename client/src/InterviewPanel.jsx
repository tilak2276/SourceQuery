import { useRef, useState } from 'react';

const DIFFICULTIES = [
  { id: 'foundations', label: 'Foundations' },
  { id: 'intermediate', label: 'Intermediate' },
  { id: 'senior', label: 'Senior' },
];

const QUESTION_COUNTS = [
  { id: 3, label: '3' },
  { id: 5, label: '5' },
  { id: 8, label: '8' },
  { id: 'endless', label: 'Endless' },
];

function difficultyLabel(id) {
  return DIFFICULTIES.find(d => d.id === id)?.label || id;
}

function verdictClass(score) {
  if (score >= 8) return 'score-good';
  if (score >= 5) return 'score-mid';
  return 'score-low';
}

function renderWithCitations(text, sources, onCite) {
  return String(text || '').split(/(\[\d+\])/g).map((part, i) => {
    const match = part.match(/^\[(\d+)\]$/);
    if (!match) return part;
    const idx = Number(match[1]) - 1;
    if (idx < 0 || idx >= sources.length) return part;
    return (
      <button
        key={i}
        type="button"
        className="cite"
        onClick={() => onCite(idx)}
        aria-label={`Jump to source ${idx + 1}`}
      >
        {match[1]}
      </button>
    );
  });
}

function SourceList({ sources, indices, activeIdx, sourceRefs, IconExternal, IconChevronDown }) {
  const shown = Array.isArray(indices) && indices.length
    ? indices.map(n => n - 1).filter(i => i >= 0 && i < sources.length)
    : sources.map((_, i) => i);

  if (!shown.length) return null;

  return (
    <div className="sources-list">
      {shown.map(idx => {
        const s = sources[idx];
        return (
          <details
            key={idx}
            ref={el => { sourceRefs.current[idx] = el; }}
            className={`source-card ${activeIdx === idx ? 'highlight' : ''}`}
          >
            <summary>
              <span className="source-num">{idx + 1}</span>
              <span className="source-name" title={s.name}>{s.name}</span>
              {s.page ? <span className="anchor-tag">p. {s.page}</span> : null}
              {s.isCode && s.endLine ? (
                <span className="anchor-tag">L{s.startLine || 1}–{s.endLine}</span>
              ) : null}
              <span className="source-right">
                {s.isCode && s.url && (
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
  );
}

export default function InterviewPanel({
  selectedDoc,
  isRepoSelected,
  uploadedFileCount,
  authApi,
  busy,
  setBusy,
  setError,
  IconExternal,
  IconChevronDown,
  IconArrowRight,
  IconClose,
  error,
}) {
  const [difficulty, setDifficulty] = useState('intermediate');
  const [count, setCount] = useState('endless');
  const [focus, setFocus] = useState('');
  const [session, setSession] = useState(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [draftAnswer, setDraftAnswer] = useState('');
  const [showContext, setShowContext] = useState(false);
  const [showAnswer, setShowAnswer] = useState(false);
  const [expandAllSummary, setExpandAllSummary] = useState(false);
  const [phase, setPhase] = useState('setup'); // 'setup' | 'active' | 'summary'
  const [activeCiteIdx, setActiveCiteIdx] = useState(-1);
  const sourceRefs = useRef({});

  const canStart = isRepoSelected || uploadedFileCount > 0;
  const scopeLabel = selectedDoc
    ? isRepoSelected
      ? `${selectedDoc.name} (${selectedDoc.branch})`
      : selectedDoc.name
    : `All uploaded files (${uploadedFileCount})`;

  const jumpToSource = idx => {
    setShowContext(true);
    setActiveCiteIdx(idx);
    setTimeout(() => {
      const el = sourceRefs.current[idx];
      if (el) {
        el.open = true;
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 30);
    setTimeout(() => setActiveCiteIdx(curr => (curr === idx ? -1 : curr)), 2000);
  };

  const startSession = async e => {
    e.preventDefault();
    if (!canStart || busy) return;
    setBusy('Preparing interview questions');
    setError('');
    try {
      const data = await authApi('/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docId: selectedDoc?._id || '',
          count,
          difficulty,
          focus: focus.trim(),
        }),
      });
      setSession({
        ...data,
        items: data.questions.map(q => ({
          ...q,
          itemSources: data.sources,
          userAnswer: '',
          evaluation: null,
          skipped: false,
        })),
      });
      setCurrentIdx(0);
      setDraftAnswer('');
      setShowContext(false);
      setShowAnswer(false);
      setExpandAllSummary(false);
      setPhase('active');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const submitAnswer = async () => {
    const answerText = draftAnswer.trim();
    if (!answerText || busy || !session) return;
    const item = session.items[currentIdx];
    const activeSources = item.itemSources || session.sources;
    setBusy('Evaluating answer');
    setError('');
    try {
      const data = await authApi('/interview/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: item.question,
          rubric: item.rubric,
          userAnswer: answerText,
          sources: activeSources,
          difficulty: session.difficulty,
          isRepo: session.isRepo,
          scopeName: session.scopeName,
        }),
      });
      setSession(prev => ({
        ...prev,
        items: prev.items.map((it, i) =>
          i === currentIdx ? { ...it, userAnswer: answerText, evaluation: data.evaluation, skipped: false } : it
        ),
      }));
      setShowContext(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const skipQuestion = () => {
    if (!session || busy) return;
    setSession(prev => ({
      ...prev,
      items: prev.items.map((it, i) => (i === currentIdx ? { ...it, skipped: true } : it)),
    }));
    goNext();
  };

  const askFollowUp = async () => {
    if (!session || busy) return;
    const item = session.items[currentIdx];
    if (!item?.evaluation) return;
    const activeSources = item.itemSources || session.sources;
    setBusy('Generating follow-up');
    setError('');
    try {
      const data = await authApi('/interview/followup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: item.question,
          userAnswer: item.userAnswer,
          evaluation: item.evaluation,
          sources: activeSources,
          difficulty: session.difficulty,
          isRepo: session.isRepo,
          scopeName: session.scopeName,
        }),
      });
      const nextItem = { ...data.question, itemSources: activeSources, userAnswer: '', evaluation: null, skipped: false };
      setSession(prev => {
        const items = [...prev.items];
        items.splice(currentIdx + 1, 0, nextItem);
        return { ...prev, items };
      });
      setCurrentIdx(currentIdx + 1);
      setDraftAnswer('');
      setShowContext(false);
      setShowAnswer(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const fetchNextQuestion = async ({ switchToActive = false } = {}) => {
    if (!session || busy) return;
    setBusy('Generating next question');
    setError('');
    try {
      const data = await authApi('/interview/next', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docId: session.docId || '',
          sources: session.sources,
          difficulty: session.difficulty,
          focus: session.focus || '',
          isRepo: session.isRepo,
          scopeName: session.scopeName,
          previousQuestions: session.items.map(it => it.question),
          round: session.items.length,
        }),
      });
      const nextSources = data.sources?.length ? data.sources : session.sources;
      const nextItem = { ...data.question, itemSources: nextSources, userAnswer: '', evaluation: null, skipped: false };
      const nextIdx = session.items.length;
      setSession(prev => ({
        ...prev,
        items: [...prev.items, nextItem],
      }));
      setCurrentIdx(nextIdx);
      setDraftAnswer('');
      setShowContext(false);
      setShowAnswer(false);
      if (switchToActive) setPhase('active');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const goNext = () => {
    if (!session) return;
    if (currentIdx + 1 < session.items.length) {
      setCurrentIdx(currentIdx + 1);
      setDraftAnswer('');
      setShowContext(false);
      setShowAnswer(false);
    } else if (session.endless) {
      fetchNextQuestion();
    } else {
      setPhase('summary');
    }
  };

  const resetToSetup = () => {
    setPhase('setup');
    setSession(null);
    setCurrentIdx(0);
    setDraftAnswer('');
    setShowContext(false);
    setShowAnswer(false);
    setExpandAllSummary(false);
    setError('');
  };

  const currentItem = session?.items?.[currentIdx];
  const currentSources = currentItem?.itemSources || session?.sources || [];
  const isLastBuffered = session ? currentIdx + 1 >= session.items.length : false;
  const progressPct = session && !session.endless
    ? Math.round(((currentIdx + (currentItem?.evaluation ? 1 : 0)) / session.items.length) * 100)
    : 0;

  return (
    <main className="chat">
      <div className="chat-inner">
        {error && (
          <div className="error-banner int-error" role="alert">
            <span>{error}</span>
            <button type="button" className="icon-close" onClick={() => setError('')} aria-label="Dismiss error">
              <IconClose />
            </button>
          </div>
        )}

        {phase === 'setup' && (
          <section className="hero int-setup">
            <p className="hero-kicker">{scopeLabel}</p>
            <h2>Practice with a source-grounded interviewer</h2>
            <p className="hero-sub">
              Generates open-ended questions directly from your selected {isRepoSelected ? 'repository files' : 'uploaded documents'}, grades each answer against exact passages, and asks probing follow-ups.
            </p>

            <form className="int-config" onSubmit={startSession}>
              <div className="int-config-row">
                <div className="int-field">
                  <span className="field-label">Difficulty</span>
                  <div className="source-tabs int-seg" role="radiogroup" aria-label="Interview difficulty">
                    {DIFFICULTIES.map(d => (
                      <button
                        key={d.id}
                        type="button"
                        role="radio"
                        aria-checked={difficulty === d.id}
                        className={`source-tab ${difficulty === d.id ? 'active' : ''}`}
                        onClick={() => setDifficulty(d.id)}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="int-field int-field-count">
                  <span className="field-label">Questions</span>
                  <div className="source-tabs int-seg" role="radiogroup" aria-label="Question count">
                    {QUESTION_COUNTS.map(n => (
                      <button
                        key={String(n.id)}
                        type="button"
                        role="radio"
                        aria-checked={count === n.id}
                        className={`source-tab ${typeof n.id === 'number' ? 'int-mono' : ''} ${count === n.id ? 'active' : ''}`}
                        onClick={() => setCount(n.id)}
                      >
                        {n.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <label className="field-group">
                <span className="field-label">Focus area (optional)</span>
                <input
                  type="text"
                  className="field-input"
                  placeholder={isRepoSelected ? 'Architecture, auth, API routes, error handling' : 'Key metrics, experience, edge cases, policies'}
                  value={focus}
                  onChange={e => setFocus(e.target.value)}
                  disabled={!!busy}
                />
              </label>

              <div className="int-setup-actions">
                <button type="submit" className="btn-primary int-start-btn" disabled={!canStart || !!busy}>
                  <span>{busy ? busy : 'Start interview'}</span>
                  {!busy && <IconArrowRight />}
                </button>
                {!canStart && (
                  <span className="field-hint">Upload a document or select a GitHub repo first</span>
                )}
              </div>
            </form>
          </section>
        )}

        {phase === 'active' && session && currentItem && (
          <section className="int-session">
            <div className="int-progress-bar-head">
              <div className="int-progress-meta">
                <span className="int-progress-text">
                  {session.endless
                    ? `Question ${currentIdx + 1}`
                    : `Question ${currentIdx + 1} of ${session.items.length}`}
                </span>
                <span className="meta-text">
                  {difficultyLabel(session.difficulty)}{session.endless ? ' · Endless' : ''}
                </span>
              </div>
              <div className="int-head-actions">
                <button type="button" className="btn-secondary btn-xs" onClick={() => setPhase('summary')} disabled={!!busy}>
                  Finish
                </button>
                <button type="button" className="btn-secondary btn-xs" onClick={resetToSetup} disabled={!!busy}>
                  New session
                </button>
              </div>
            </div>
            {!session.endless && (
              <div className="int-track" aria-hidden="true">
                <span className="int-track-fill" style={{ width: `${progressPct}%` }} />
              </div>
            )}

            <article className="int-question-block">
              <div className="int-q-meta">
                <span className="anchor-tag">{currentItem.topic}</span>
                {currentItem.isFollowUp && <span className="anchor-tag int-followup-tag">Follow-up</span>}
              </div>
              <h2 className="int-question-text">{currentItem.question}</h2>
            </article>

            {!currentItem.evaluation ? (
              <div className="int-answer-box">
                <label className="field-label" htmlFor="interview-answer">Your answer</label>
                <textarea
                  id="interview-answer"
                  className="int-textarea"
                  rows={5}
                  placeholder="Explain your reasoning in your own words (Ctrl+Enter to submit)"
                  value={draftAnswer}
                  onChange={e => setDraftAnswer(e.target.value)}
                  onKeyDown={e => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      submitAnswer();
                    }
                  }}
                  disabled={!!busy}
                />
                <div className="int-answer-actions">
                  <div className="int-answer-right">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setShowContext(v => !v)}
                      disabled={!!busy}
                    >
                      {showContext ? 'Hide context' : 'Show context'}
                    </button>
                    {currentItem.sampleAnswer && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setShowAnswer(v => !v)}
                        disabled={!!busy}
                      >
                        {showAnswer ? 'Hide answer' : 'Reveal answer'}
                      </button>
                    )}
                  </div>
                  <div className="int-answer-right">
                    <button type="button" className="btn-secondary" onClick={skipQuestion} disabled={!!busy}>
                      Skip
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={submitAnswer}
                      disabled={!!busy || !draftAnswer.trim()}
                    >
                      {busy === 'Evaluating answer' ? 'Evaluating' : 'Submit answer'}
                    </button>
                  </div>
                </div>

                {showAnswer && currentItem.sampleAnswer && (
                  <div className="int-ideal">
                    <span className="insp-label">Model answer</span>
                    <p>{renderWithCitations(currentItem.sampleAnswer, currentSources, jumpToSource)}</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="int-feedback">
                <div className="int-user-answer">
                  <span className="insp-label">Your answer</span>
                  <p>{currentItem.userAnswer}</p>
                </div>

                <div className="int-score-row">
                  <div className="int-score-main">
                    <span className={`int-score-num ${verdictClass(currentItem.evaluation.score)}`}>
                      {currentItem.evaluation.score}
                      <span className="int-score-den"> / 10</span>
                    </span>
                    <span className="anchor-tag">{currentItem.evaluation.verdict}</span>
                  </div>
                  <div className="int-eval-actions">
                    <button type="button" className="btn-secondary" onClick={askFollowUp} disabled={!!busy}>
                      {busy === 'Generating follow-up' ? 'Preparing' : 'Ask follow-up'}
                    </button>
                    <button type="button" className="btn-primary" onClick={goNext} disabled={!!busy}>
                      {busy === 'Generating next question'
                        ? 'Loading'
                        : session.endless || !isLastBuffered
                          ? 'Next question'
                          : 'View summary'}
                    </button>
                  </div>
                </div>

                <p className="answer">
                  {renderWithCitations(currentItem.evaluation.feedback, currentSources, jumpToSource)}
                </p>

                {(currentItem.evaluation.covered.length > 0 || currentItem.evaluation.missed.length > 0) && (
                  <div className="int-points-grid">
                    {currentItem.evaluation.covered.length > 0 && (
                      <div className="int-points-card">
                        <span className="insp-label">Covered</span>
                        <ul>
                          {currentItem.evaluation.covered.map((pt, i) => <li key={i}>{pt}</li>)}
                        </ul>
                      </div>
                    )}
                    {currentItem.evaluation.missed.length > 0 && (
                      <div className="int-points-card">
                        <span className="insp-label">Missed or worth adding</span>
                        <ul>
                          {currentItem.evaluation.missed.map((pt, i) => <li key={i}>{pt}</li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {currentItem.evaluation.idealAnswer && (
                  <div className="int-ideal">
                    <span className="insp-label">Strong reference answer</span>
                    <p>{renderWithCitations(currentItem.evaluation.idealAnswer, currentSources, jumpToSource)}</p>
                  </div>
                )}
              </div>
            )}

            {showContext && (
              <div className="sources">
                <div className="sources-head">
                  <span>Source context</span>
                  <span className="sources-origin">{session.isRepo ? 'Live from GitHub' : 'Document excerpt'}</span>
                </div>
                <SourceList
                  sources={currentSources}
                  indices={currentItem.evaluation?.sourceIndices?.length ? currentItem.evaluation.sourceIndices : currentItem.sourceIndices}
                  activeIdx={activeCiteIdx}
                  sourceRefs={sourceRefs}
                  IconExternal={IconExternal}
                  IconChevronDown={IconChevronDown}
                />
              </div>
            )}
          </section>
        )}

        {phase === 'summary' && session && (() => {
          const graded = session.items.filter(it => it.evaluation);
          const skippedCount = session.items.filter(it => it.skipped && !it.evaluation).length;
          const avg = graded.length
            ? (graded.reduce((sum, it) => sum + it.evaluation.score, 0) / graded.length).toFixed(1)
            : '—';

          return (
            <section className="int-summary">
              <p className="hero-kicker">{session.scopeName} · {difficultyLabel(session.difficulty)}</p>
              <div className="int-progress-bar-head">
                <h2 className="int-summary-title">Interview summary</h2>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => setExpandAllSummary(v => !v)}
                >
                  {expandAllSummary ? 'Collapse all' : 'Show all answers'}
                </button>
              </div>

              <div className="int-stat-row">
                <div className="kv-card">
                  <span>Average score</span>
                  <strong className="int-stat-fig">{avg === '—' ? '—' : `${avg} / 10`}</strong>
                </div>
                <div className="kv-card">
                  <span>Answered</span>
                  <strong className="int-stat-fig">{graded.length}</strong>
                </div>
                <div className="kv-card">
                  <span>Skipped</span>
                  <strong className="int-stat-fig">{skippedCount}</strong>
                </div>
              </div>

              <div className="int-summary-list">
                {session.items.map((item, idx) => {
                  const refAnswer = item.evaluation?.idealAnswer || item.sampleAnswer;
                  return (
                  <details key={`${idx}-${expandAllSummary}`} open={expandAllSummary || undefined} className="int-summary-item">
                    <summary>
                      <span className="source-num">{idx + 1}</span>
                      <span className="int-summary-q">{item.question}</span>
                      <span className="source-right">
                        {item.evaluation ? (
                          <span className={`anchor-tag int-mono ${verdictClass(item.evaluation.score)}`}>
                            {item.evaluation.score}/10
                          </span>
                        ) : (
                          <span className="meta-text">{item.skipped ? 'Skipped' : 'Unanswered'}</span>
                        )}
                        <span className="source-chevron" aria-hidden="true"><IconChevronDown /></span>
                      </span>
                    </summary>
                    <div className="int-summary-body">
                      {item.userAnswer && (
                        <div>
                          <span className="insp-label">Your answer</span>
                          <p>{item.userAnswer}</p>
                        </div>
                      )}
                      {item.evaluation && (
                        <div>
                          <span className="insp-label">Feedback</span>
                          <p>{item.evaluation.feedback}</p>
                        </div>
                      )}
                      {refAnswer && (
                        <div>
                          <span className="insp-label">Model answer</span>
                          <p>{refAnswer}</p>
                        </div>
                      )}
                    </div>
                  </details>
                  );
                })}
              </div>

              <div className="int-setup-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => fetchNextQuestion({ switchToActive: true })}
                  disabled={!!busy}
                >
                  {busy === 'Generating next question' ? 'Loading' : 'Ask another question'}
                </button>
                <button type="button" className="btn-secondary" onClick={resetToSetup} disabled={!!busy}>
                  New session
                </button>
              </div>
            </section>
          );
        })()}
      </div>
    </main>
  );
}
