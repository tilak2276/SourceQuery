import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEvaluationPrompt,
  buildFollowUpPrompt,
  buildNextQuestionPrompt,
  buildQuestionPrompt,
  normalizeEvaluation,
  normalizeFollowUp,
  normalizeQuestions,
  normalizeSingleQuestion,
  parseJsonObject,
  pickSpreadChunks,
  validateInterviewConfig,
} from './interview.js';

test('validateInterviewConfig clamps count, supports endless, and normalizes difficulty', () => {
  const c = validateInterviewConfig({ docId: 'abc', count: 99, difficulty: 'SENIOR', focus: '  API design ' });
  assert.equal(c.docId, 'abc');
  assert.equal(c.count, 8);
  assert.equal(c.endless, false);
  assert.equal(c.difficulty, 'senior');
  assert.equal(c.focus, 'API design');

  const d = validateInterviewConfig({ count: 1, difficulty: 'unknown' });
  assert.equal(d.count, 2);
  assert.equal(d.endless, false);
  assert.equal(d.difficulty, 'intermediate');

  const e = validateInterviewConfig({ count: 'endless', difficulty: 'foundations' });
  assert.equal(e.endless, true);
  assert.equal(e.count, 3);
  assert.equal(e.difficulty, 'foundations');
});

test('pickSpreadChunks selects evenly distributed chunks and rotates across offset', () => {
  const chunks = Array.from({ length: 20 }, (_, i) => ({ name: 'doc.pdf', page: i + 1, text: `Chunk ${i}` }));
  const spread = pickSpreadChunks(chunks, 5);
  assert.equal(spread.length, 5);
  assert.equal(spread[0].page, 1);
  assert.equal(spread[4].page, 20);
  assert.ok(spread[2].page > spread[0].page && spread[2].page < spread[4].page);

  const rotated = pickSpreadChunks(chunks, 5, 4);
  assert.equal(rotated[0].page, 5);
});

test('parseJsonObject handles raw JSON and markdown code fences', () => {
  assert.deepEqual(parseJsonObject('{"score":8}'), { score: 8 });
  assert.deepEqual(parseJsonObject('Here you go:\n```json\n{"score":7,"verdict":"Solid"}\n```'), { score: 7, verdict: 'Solid' });
  assert.equal(parseJsonObject('no json here'), null);
});

test('normalizeQuestions filters empty items and clamps out-of-range sourceIndices', () => {
  const raw = JSON.stringify({
    questions: [
      { question: 'Why use session hashes?', topic: 'Auth security', sourceIndices: [1, 99, 1], rubric: 'Hash tokens', sampleAnswer: 'To prevent session hijacking on DB leaks [1].' },
      { question: '   ', topic: 'Empty' },
      { question: 'How does fallback work?', sourceIndices: [] },
    ],
  });
  const out = normalizeQuestions(raw, 3, 'senior');
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].sourceIndices, [1]);
  assert.equal(out[0].difficulty, 'senior');
  assert.equal(out[0].sampleAnswer, 'To prevent session hijacking on DB leaks [1].');
  assert.deepEqual(out[1].sourceIndices, [1]);
});

test('normalizeEvaluation clamps scores, infers verdicts, and sanitizes lists', () => {
  const out = normalizeEvaluation(
    JSON.stringify({
      score: 14,
      verdict: 'Amazing',
      feedback: 'Spot on [1].',
      covered: ['Used SHA-256', ''],
      missed: ['Mention TTL expiry'],
      idealAnswer: 'Store hashed tokens with TTL [1].',
      sourceIndices: [2, 0],
    }),
    2
  );
  assert.equal(out.score, 10);
  assert.equal(out.verdict, 'Strong');
  assert.deepEqual(out.covered, ['Used SHA-256']);
  assert.deepEqual(out.missed, ['Mention TTL expiry']);
  assert.deepEqual(out.sourceIndices, [2]);
});

test('normalizeFollowUp and prompt builders include numbered sources and context', () => {
  const sources = [{ name: 'server/auth.js', isCode: true, startLine: 1, endLine: 2, text: 'lineA\nlineB' }];
  const qp = buildQuestionPrompt({ sources, scopeName: 'org/repo', isRepo: true, difficulty: 'senior', focus: 'auth', count: 3 });
  assert.match(qp, /1 \| lineA/);
  assert.match(qp, /Difficulty: senior/);
  assert.match(qp, /auth/);

  const ep = buildEvaluationPrompt({ sources, scopeName: 'org/repo', isRepo: true, question: 'Explain auth', userAnswer: 'Uses scrypt', difficulty: 'senior' });
  assert.match(ep, /Uses scrypt/);

  const fp = buildFollowUpPrompt({ sources, scopeName: 'org/repo', isRepo: true, question: 'Explain auth', userAnswer: 'Uses scrypt', evaluation: { score: 6, missed: ['timingSafeEqual'] } });
  assert.match(fp, /timingSafeEqual/);

  const fu = normalizeFollowUp('{"question":"Why use timingSafeEqual?","topic":"Crypto","sourceIndices":[1],"sampleAnswer":"Prevents timing attacks [1]."}', 1, 'senior');
  assert.equal(fu.isFollowUp, true);
  assert.equal(fu.question, 'Why use timingSafeEqual?');
  assert.equal(fu.sampleAnswer, 'Prevents timing attacks [1].');

  const np = buildNextQuestionPrompt({
    sources,
    scopeName: 'org/repo',
    isRepo: true,
    difficulty: 'senior',
    previousQuestions: ['How does auth work?'],
  });
  assert.match(np, /Already asked questions/);
  assert.match(np, /How does auth work\?/);
  const nq = normalizeSingleQuestion('{"question":"What fails under concurrency?","topic":"Edge cases","sourceIndices":[1],"sampleAnswer":"In-memory limiter resets [1]."}', 1, 'senior');
  assert.equal(nq.isFollowUp, false);
  assert.equal(nq.sampleAnswer, 'In-memory limiter resets [1].');
});
