import 'dotenv/config';
import { createHash } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import mongoose from 'mongoose';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  clearSessionCookie,
  createRateLimiter,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  parseAllowedOrigins,
  parseCookies,
  setSessionCookie,
  validateCredentials,
  verifyPassword,
} from './auth.js';
import {
  extractPages,
  chunkPages,
  embed,
  topK,
  answer,
  answerStream,
  buildPrompt,
  completeText,
  getOllamaStatus,
  getConfiguredProvider,
  SYSTEM,
} from './rag.js';
import {
  parseGitHubUrl,
  fetchRepoMeta,
  fetchRepoTree,
  selectRelevantFiles,
  fetchRawFiles,
  formatFileSources,
  buildRepoPrompt,
  CODE_SYSTEM,
} from './github.js';
import {
  EVALUATOR_SYSTEM,
  INTERVIEWER_SYSTEM,
  buildEvaluationPrompt,
  buildFollowUpPrompt,
  buildNextQuestionPrompt,
  buildQuestionPrompt,
  normalizeEvaluation,
  normalizeFollowUp,
  normalizeQuestions,
  normalizeSingleQuestion,
  pickSpreadChunks,
  sanitizeSources,
  validateInterviewConfig,
} from './interview.js';

const User = mongoose.model('User', new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, default: '' },
  passwordHash: { type: String, required: true },
}, { timestamps: true }));

const Session = mongoose.model('Session', new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  expiresAt: { type: Date, required: true },
}, { timestamps: true }).index({ expiresAt: 1 }, { expireAfterSeconds: 0 }));

const docSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: String,
  sourceType: { type: String, enum: ['file', 'github'], default: 'file' },
  chunks: { type: Number, default: 0 },
  hash: { type: String, index: true },
  repoUrl: String,
  owner: String,
  repo: String,
  branch: String,
  subpath: String,
  fileCount: { type: Number, default: 0 },
}, { timestamps: true });
docSchema.index({ userId: 1, createdAt: -1 });
docSchema.index({ userId: 1, hash: 1 });
const Doc = mongoose.model('Doc', docSchema);

const chunkSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  docId: { type: mongoose.Schema.Types.ObjectId, index: true },
  name: String,
  page: { type: Number, default: null },
  text: String,
  embedding: [Number],
});
chunkSchema.index({ userId: 1, docId: 1 });
const Chunk = mongoose.model('Chunk', chunkSchema);

const app = express();
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

const allowedOrigins = parseAllowedOrigins(process.env.CLIENT_ORIGIN);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(Object.assign(new Error('Origin not allowed by CORS'), { status: 403 }));
    },
    credentials: true,
  }),
  express.json()
);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const MIN_SCORE = Number(process.env.MIN_SCORE ?? 0.25);
const NO_MATCH_ANSWER = 'I could not find relevant information in your uploaded documents.';
const NO_REPO_FILES_ANSWER = 'I could not fetch matching readable files from this GitHub repository.';

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many authentication attempts, try again in a few minutes',
});

const askLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  keyFn: req => req.user?.id || req.ip,
  message: 'Rate limit reached, wait a minute before asking again',
});

const ingestLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyFn: req => req.user?.id || req.ip,
  message: 'Too many uploads or connections, try again shortly',
});

function publicUser(user) {
  return {
    id: String(user._id),
    email: user.email,
    name: user.name || '',
  };
}

async function resolveUser(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;

  const tokenHash = hashSessionToken(token);
  const session = await Session.findOne({ tokenHash, expiresAt: { $gt: new Date() } }).lean();
  if (!session) return null;

  const user = await User.findById(session.userId).lean();
  if (!user) return null;
  return publicUser(user);
}

async function requireAuth(req, res, next) {
  const user = await resolveUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in to continue' });
  req.user = user;
  return next();
}

async function createSessionForUser(res, userId) {
  const token = createSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await Session.create({ tokenHash, userId, expiresAt });
  setSessionCookie(res, token);
}

async function retrieveSources(question, docId, userId) {
  const userObjId = new mongoose.Types.ObjectId(userId);
  const filter = docId
    ? { userId: userObjId, docId: new mongoose.Types.ObjectId(docId) }
    : { userId: userObjId };
  const count = await Chunk.countDocuments(filter);
  if (!count) throw Object.assign(new Error('Upload a document first.'), { status: 400 });

  const [query] = await embed([question]);
  let ranked;

  if (process.env.VECTOR_SEARCH_INDEX) {
    try {
      const stage = {
        index: process.env.VECTOR_SEARCH_INDEX,
        path: 'embedding',
        queryVector: query,
        numCandidates: 50,
        limit: 5,
        filter,
      };
      ranked = await Chunk.aggregate([
        { $vectorSearch: stage },
        { $project: { name: 1, page: 1, text: 1, score: { $meta: 'vectorSearchScore' } } },
      ]);
    } catch (err) {
      console.warn('Atlas Vector Search failed, falling back to local cosine search:', err.message);
    }
  }

  if (!ranked) {
    const chunks = await Chunk.find(filter).lean();
    ranked = topK(query, chunks);
  }

  return ranked
    .filter(s => s.score >= MIN_SCORE)
    .map(({ name, page = null, text, score }) => ({ name, page, text, score }));
}

async function retrieveGitHubContext(question, doc, onStatus) {
  onStatus?.('Fetching file tree');
  const tree = await fetchRepoTree(doc.owner, doc.repo, doc.branch, doc.subpath || '');
  if (!tree.files.length) {
    return { sources: [], totalFiles: 0, truncated: tree.truncated };
  }

  onStatus?.(`Picking relevant files from ${tree.files.length} files`);
  const selected = await selectRelevantFiles(question, tree.files, completeText, 6);

  onStatus?.(`Reading ${selected.length} file${selected.length === 1 ? '' : 's'} from GitHub`);
  const fetched = await fetchRawFiles(doc.owner, doc.repo, doc.branch, selected);
  const sources = formatFileSources(doc.owner, doc.repo, doc.branch, fetched);
  return { sources, totalFiles: tree.files.length, truncated: tree.truncated };
}

/* Auth routes */
app.post('/api/auth/register', authLimiter, async (req, res) => {
  const { email, password, name } = validateCredentials(req.body, { isRegister: true });
  const existing = await User.findOne({ email }).lean();
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }
  const passwordHash = await hashPassword(password);
  let user;
  try {
    user = await User.create({ email, name, passwordHash });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    throw err;
  }
  await createSessionForUser(res, user._id);
  return res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const { email, password } = validateCredentials(req.body, { isRegister: false });
  const user = await User.findOne({ email }).lean();
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  await createSessionForUser(res, user._id);
  return res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', async (req, res) => {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE_NAME];
  if (token) {
    await Session.deleteOne({ tokenHash: hashSessionToken(token) });
  }
  clearSessionCookie(res);
  return res.status(204).end();
});

app.get('/api/auth/me', async (req, res) => {
  const user = await resolveUser(req);
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  return res.json({ user });
});

/* Health / Status (minimal when unauthenticated) */
app.get('/api/status', async (req, res) => {
  const user = await resolveUser(req);
  const db = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
  if (!user) {
    return res.json({ authRequired: true, authenticated: false, db });
  }
  const llm = await getOllamaStatus();
  return res.json({
    ...llm,
    authRequired: true,
    authenticated: true,
    minScore: MIN_SCORE,
    retrievalMode: process.env.VECTOR_SEARCH_INDEX ? 'atlas-vector-search' : 'local-cosine',
    githubTokenConfigured: Boolean(process.env.GITHUB_TOKEN?.trim()),
    db,
  });
});

/* Protected document & repo routes */
app.get('/api/documents', requireAuth, async (req, res) => {
  const docs = await Doc.find({ userId: req.user.id }).sort('-createdAt');
  res.json(docs);
});

app.post('/api/documents', requireAuth, ingestLimiter, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file to upload' });
  const hash = createHash('sha256').update(req.file.buffer).digest('hex');
  const existing = await Doc.findOne({ userId: req.user.id, hash });
  if (existing) {
    return res.status(409).json({ error: `"${existing.name}" is already uploaded`, doc: existing });
  }
  const chunks = chunkPages(await extractPages(req.file));
  if (!chunks.length) return res.status(400).json({ error: 'No text found. Scanned PDFs need OCR first' });
  const vectors = await embed(chunks.map(c => c.text));
  const doc = await Doc.create({
    userId: req.user.id,
    name: req.file.originalname,
    sourceType: 'file',
    chunks: chunks.length,
    hash,
  });
  try {
    await Chunk.insertMany(
      chunks.map((c, i) => ({
        userId: req.user.id,
        docId: doc._id,
        name: doc.name,
        page: c.page,
        text: c.text,
        embedding: vectors[i],
      }))
    );
  } catch (err) {
    await Doc.findByIdAndDelete(doc._id);
    throw err;
  }
  res.status(201).json(doc);
});

app.post('/api/github', requireAuth, ingestLimiter, async (req, res) => {
  const { url, branch, subpath } = req.body || {};
  const parsed = parseGitHubUrl(url, branch, subpath);
  const meta = await fetchRepoMeta(parsed.owner, parsed.repo, parsed.branch);
  const resolvedBranch = meta.branch;
  const resolvedSubpath = parsed.subpath || '';

  const existing = await Doc.findOne({
    userId: req.user.id,
    sourceType: 'github',
    owner: meta.owner,
    repo: meta.repo,
    branch: resolvedBranch,
    subpath: resolvedSubpath,
  });
  if (existing) {
    return res.status(409).json({ error: `"${existing.name}" (${resolvedBranch}) is already connected`, doc: existing });
  }

  const tree = await fetchRepoTree(meta.owner, meta.repo, resolvedBranch, resolvedSubpath);
  if (!tree.files.length) {
    return res.status(400).json({ error: 'No readable text or code files found at that GitHub location' });
  }

  const name = resolvedSubpath ? `${meta.owner}/${meta.repo}/${resolvedSubpath}` : `${meta.owner}/${meta.repo}`;
  const doc = await Doc.create({
    userId: req.user.id,
    name,
    sourceType: 'github',
    chunks: 0,
    hash: createHash('sha256').update(`github:${meta.owner}/${meta.repo}@${resolvedBranch}:${resolvedSubpath}`).digest('hex'),
    repoUrl: meta.repoUrl,
    owner: meta.owner,
    repo: meta.repo,
    branch: resolvedBranch,
    subpath: resolvedSubpath,
    fileCount: tree.files.length,
  });
  res.status(201).json(doc);
});

app.delete('/api/documents/:id', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid document id' });
  const doc = await Doc.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  await Chunk.deleteMany({ docId: doc._id, userId: req.user.id });
  res.status(204).end();
});

app.post('/api/ask', requireAuth, askLimiter, async (req, res) => {
  const { question, docId } = req.body || {};
  if (!question?.trim()) return res.status(400).json({ error: 'Type a question first' });
  if (docId && !mongoose.isValidObjectId(docId)) return res.status(400).json({ error: 'Invalid document id' });

  const selectedDoc = docId ? await Doc.findOne({ _id: docId, userId: req.user.id }).lean() : null;
  if (docId && !selectedDoc) return res.status(404).json({ error: 'Selected item not found' });

  if (selectedDoc?.sourceType === 'github') {
    const { sources, totalFiles } = await retrieveGitHubContext(question, selectedDoc);
    if (!sources.length) return res.json({ answer: NO_REPO_FILES_ANSWER, sources: [] });
    const prompt = buildRepoPrompt(question, selectedDoc.name, selectedDoc.branch, sources, totalFiles);
    const text = await answer(question, sources, { system: CODE_SYSTEM, prompt });
    return res.json({ answer: text, sources });
  }

  const sources = await retrieveSources(question, docId, req.user.id);
  if (!sources.length) return res.json({ answer: NO_MATCH_ANSWER, sources: [] });
  res.json({ answer: await answer(question, sources), sources });
});

app.post('/api/ask/stream', requireAuth, askLimiter, async (req, res) => {
  const { question, docId } = req.body || {};
  if (!question?.trim()) return res.status(400).json({ error: 'Type a question first' });
  if (docId && !mongoose.isValidObjectId(docId)) return res.status(400).json({ error: 'Invalid document id' });

  const selectedDoc = docId ? await Doc.findOne({ _id: docId, userId: req.user.id }).lean() : null;
  if (docId && !selectedDoc) return res.status(404).json({ error: 'Selected item not found' });

  const { configuredModel } = getConfiguredProvider();
  const isGitHub = selectedDoc?.sourceType === 'github';

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (event, data) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    let sources;
    let prompt;
    let system = SYSTEM;
    let noMatchText = NO_MATCH_ANSWER;

    if (isGitHub) {
      system = CODE_SYSTEM;
      noMatchText = NO_REPO_FILES_ANSWER;
      const gh = await retrieveGitHubContext(question, selectedDoc, message => send('status', { message }));
      sources = gh.sources;
      prompt = sources.length
        ? buildRepoPrompt(question, selectedDoc.name, selectedDoc.branch, sources, gh.totalFiles)
        : '';
    } else {
      send('status', { message: 'Searching document passages' });
      sources = await retrieveSources(question, docId, req.user.id);
      prompt = sources.length ? buildPrompt(question, sources) : '';
    }

    send('sources', sources);
    if (!sources.length) {
      send('meta', {
        model: configuredModel,
        system,
        prompt: isGitHub ? '(Skipped LLM answer — no readable files matched)' : '(Skipped LLM call — no chunk passed MIN_SCORE)',
        shortCircuited: true,
        mode: isGitHub ? 'live-github' : 'rag',
      });
      send('token', { token: noMatchText });
      send('done', { shortCircuited: true, totalMs: 0 });
      return res.end();
    }

    send('meta', {
      model: configuredModel,
      system,
      prompt,
      shortCircuited: false,
      mode: isGitHub ? 'live-github' : 'rag',
    });

    const result = await answerStream(
      question,
      sources,
      token => send('token', { token }),
      controller.signal,
      { system, prompt }
    );
    send('done', result?.stats || {});
  } catch (err) {
    if (err.name !== 'AbortError') send('error', { error: err.message });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

/* Protected interview / questionnaire routes */
app.post('/api/interview/start', requireAuth, askLimiter, async (req, res) => {
  const { docId, count, endless, difficulty, focus } = validateInterviewConfig(req.body || {});
  if (docId && !mongoose.isValidObjectId(docId)) return res.status(400).json({ error: 'Invalid document id' });

  const selectedDoc = docId ? await Doc.findOne({ _id: docId, userId: req.user.id }).lean() : null;
  if (docId && !selectedDoc) return res.status(404).json({ error: 'Selected item not found' });

  const isRepo = selectedDoc?.sourceType === 'github';
  const scopeName = selectedDoc ? selectedDoc.name : 'All uploaded files';
  let sources;

  if (isRepo) {
    const selectionQuery = focus
      ? `Core architecture, key entry points, and ${focus}`
      : 'Main entry point, core architecture, API routes, business logic, data models, and configuration';
    const gh = await retrieveGitHubContext(selectionQuery, selectedDoc);
    sources = sanitizeSources(gh.sources);
    if (!sources.length) {
      return res.status(400).json({ error: 'Could not read source files from this repository' });
    }
  } else {
    const userObjId = new mongoose.Types.ObjectId(req.user.id);
    const filter = docId
      ? { userId: userObjId, docId: new mongoose.Types.ObjectId(docId) }
      : { userId: userObjId };
    const chunks = await Chunk.find(filter).sort({ docId: 1, page: 1, _id: 1 }).lean();
    if (!chunks.length) {
      return res.status(400).json({ error: 'Upload a document first' });
    }
    sources = sanitizeSources(pickSpreadChunks(chunks, Math.min(8, Math.max(count + 2, 6))));
  }

  const prompt = buildQuestionPrompt({ sources, scopeName, isRepo, difficulty, focus, count });
  const raw = await completeText(INTERVIEWER_SYSTEM, prompt, { maxTokens: 3500 });
  const questions = normalizeQuestions(raw, sources.length, difficulty);
  if (!questions.length) {
    return res.status(502).json({ error: 'Could not generate interview questions, try again' });
  }

  return res.json({
    docId: selectedDoc ? String(selectedDoc._id) : '',
    scopeName,
    isRepo,
    difficulty,
    focus,
    endless,
    sources,
    questions: questions.slice(0, count),
  });
});

app.post('/api/interview/next', requireAuth, askLimiter, async (req, res) => {
  const {
    docId = '',
    sources,
    difficulty = 'intermediate',
    focus = '',
    isRepo = false,
    scopeName = 'Library',
    previousQuestions = [],
    round = 1,
  } = req.body || {};

  let activeSources = sanitizeSources(sources);
  let activeIsRepo = Boolean(isRepo);

  // Rotate through fresh document chunks so endless mode covers the entire document over time.
  if (!activeIsRepo && (!docId || mongoose.isValidObjectId(docId))) {
    const userObjId = new mongoose.Types.ObjectId(req.user.id);
    const filter = docId
      ? { userId: userObjId, docId: new mongoose.Types.ObjectId(docId) }
      : { userId: userObjId };
    const chunks = await Chunk.find(filter).sort({ docId: 1, page: 1, _id: 1 }).lean();
    if (chunks.length) {
      activeSources = sanitizeSources(pickSpreadChunks(chunks, 8, Number(round) * 3));
      activeIsRepo = false;
    }
  }

  if (!activeSources.length) {
    return res.status(400).json({ error: 'Missing source context' });
  }

  const safeDiff = validateInterviewConfig({ difficulty }).difficulty;
  const prompt = buildNextQuestionPrompt({
    sources: activeSources,
    scopeName: String(scopeName).slice(0, 160),
    isRepo: activeIsRepo,
    difficulty: safeDiff,
    focus: String(focus || '').trim().slice(0, 140),
    previousQuestions,
  });
  const raw = await completeText(INTERVIEWER_SYSTEM, prompt, { maxTokens: 1200 });
  const question = normalizeSingleQuestion(raw, activeSources.length, safeDiff);
  if (!question) {
    return res.status(502).json({ error: 'Could not generate the next question, try again' });
  }

  return res.json({ question, sources: activeSources });
});

app.post('/api/interview/evaluate', requireAuth, askLimiter, async (req, res) => {
  const { question, rubric = '', userAnswer, sources, difficulty = 'intermediate', isRepo = false, scopeName = 'Library' } = req.body || {};
  if (!question?.trim()) return res.status(400).json({ error: 'Missing interview question' });
  if (!userAnswer?.trim()) return res.status(400).json({ error: 'Write an answer before submitting' });

  const safeSources = sanitizeSources(sources);
  if (!safeSources.length) return res.status(400).json({ error: 'Missing source context' });

  const prompt = buildEvaluationPrompt({
    sources: safeSources,
    scopeName: String(scopeName).slice(0, 160),
    isRepo: Boolean(isRepo),
    question: String(question).trim(),
    rubric: String(rubric || '').trim(),
    userAnswer: String(userAnswer).trim(),
    difficulty,
  });
  const raw = await completeText(EVALUATOR_SYSTEM, prompt, { maxTokens: 1200 });
  const evaluation = normalizeEvaluation(raw, safeSources.length);
  return res.json({ evaluation });
});

app.post('/api/interview/followup', requireAuth, askLimiter, async (req, res) => {
  const { question, userAnswer, evaluation, sources, difficulty = 'intermediate', isRepo = false, scopeName = 'Library' } = req.body || {};
  if (!question?.trim()) return res.status(400).json({ error: 'Missing previous question' });

  const safeSources = sanitizeSources(sources);
  if (!safeSources.length) return res.status(400).json({ error: 'Missing source context' });

  const prompt = buildFollowUpPrompt({
    sources: safeSources,
    scopeName: String(scopeName).slice(0, 160),
    isRepo: Boolean(isRepo),
    question: String(question).trim(),
    userAnswer: String(userAnswer || '').trim(),
    evaluation,
    difficulty,
  });
  const raw = await completeText(INTERVIEWER_SYSTEM, prompt, { maxTokens: 1200 });
  const followUp = normalizeFollowUp(raw, safeSources.length, difficulty);
  if (!followUp) {
    return res.status(502).json({ error: 'Could not generate a follow-up question, try again' });
  }
  return res.json({ question: followUp });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File too large. Maximum size is 10 MB' });
  }
  res.status(err.status || 500).json({ error: err.message });
});

await mongoose.connect(process.env.MONGODB_URI);
const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || '0.0.0.0';
app.listen(port, host, () => console.log(`API on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`));
