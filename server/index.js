import 'dotenv/config';
import { createHash } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import mongoose from 'mongoose';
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

const Doc = mongoose.model('Doc', new mongoose.Schema({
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
}, { timestamps: true }));

const Chunk = mongoose.model('Chunk', new mongoose.Schema({
  docId: { type: mongoose.Schema.Types.ObjectId, index: true },
  name: String,
  page: { type: Number, default: null },
  text: String,
  embedding: [Number],
}));

const app = express();
app.use(cors({ origin: 'http://localhost:5173' }), express.json());
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const MIN_SCORE = Number(process.env.MIN_SCORE ?? 0.25);
const NO_MATCH_ANSWER = 'I could not find relevant information in your uploaded documents.';
const NO_REPO_FILES_ANSWER = 'I could not fetch matching readable files from this GitHub repository.';

async function retrieveSources(question, docId) {
  const filter = docId ? { docId: new mongoose.Types.ObjectId(docId) } : {};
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
      };
      if (docId) stage.filter = filter;
      ranked = await Chunk.aggregate([
        { $vectorSearch: stage },
        { $project: { name: 1, page: 1, text: 1, score: { $meta: 'vectorSearchScore' } } },
      ]);
    } catch (err) {
      console.warn('Atlas Vector Search failed, falling back to local cosine search:', err.message);
    }
  }

  if (!ranked) {
    const chunks = await Chunk.find(docId ? { docId } : {}).lean();
    ranked = topK(query, chunks);
  }

  return ranked
    .filter(s => s.score >= MIN_SCORE)
    .map(({ name, page = null, text, score }) => ({ name, page, text, score }));
}

async function retrieveGitHubContext(question, doc, onStatus) {
  onStatus?.('Fetching repo file tree…');
  const tree = await fetchRepoTree(doc.owner, doc.repo, doc.branch, doc.subpath || '');
  if (!tree.files.length) {
    return { sources: [], totalFiles: 0, truncated: tree.truncated };
  }

  onStatus?.(`Picking relevant files from ${tree.files.length} files…`);
  const selected = await selectRelevantFiles(question, tree.files, completeText, 6);

  onStatus?.(`Reading ${selected.length} file${selected.length === 1 ? '' : 's'} from GitHub…`);
  const fetched = await fetchRawFiles(doc.owner, doc.repo, doc.branch, selected);
  const sources = formatFileSources(doc.owner, doc.repo, doc.branch, fetched);
  return { sources, totalFiles: tree.files.length, truncated: tree.truncated };
}

app.get('/api/status', async (req, res) => {
  const llm = await getOllamaStatus();
  res.json({
    ...llm,
    minScore: MIN_SCORE,
    retrievalMode: process.env.VECTOR_SEARCH_INDEX ? 'atlas-vector-search' : 'local-cosine',
    githubTokenConfigured: Boolean(process.env.GITHUB_TOKEN?.trim()),
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  });
});

app.get('/api/documents', async (req, res) => res.json(await Doc.find().sort('-createdAt')));

app.post('/api/documents', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file to upload.' });
  const hash = createHash('sha256').update(req.file.buffer).digest('hex');
  const existing = await Doc.findOne({ hash });
  if (existing) {
    return res.status(409).json({ error: `"${existing.name}" is already uploaded.`, doc: existing });
  }
  const chunks = chunkPages(await extractPages(req.file));
  if (!chunks.length) return res.status(400).json({ error: 'No text found. Scanned PDFs need OCR first.' });
  const vectors = await embed(chunks.map(c => c.text));
  const doc = await Doc.create({ name: req.file.originalname, sourceType: 'file', chunks: chunks.length, hash });
  try {
    await Chunk.insertMany(
      chunks.map((c, i) => ({ docId: doc._id, name: doc.name, page: c.page, text: c.text, embedding: vectors[i] }))
    );
  } catch (err) {
    await Doc.findByIdAndDelete(doc._id);
    throw err;
  }
  res.status(201).json(doc);
});

app.post('/api/github', async (req, res) => {
  const { url, branch, subpath } = req.body || {};
  const parsed = parseGitHubUrl(url, branch, subpath);
  const meta = await fetchRepoMeta(parsed.owner, parsed.repo, parsed.branch);
  const resolvedBranch = meta.branch;
  const resolvedSubpath = parsed.subpath || '';

  const existing = await Doc.findOne({
    sourceType: 'github',
    owner: meta.owner,
    repo: meta.repo,
    branch: resolvedBranch,
    subpath: resolvedSubpath,
  });
  if (existing) {
    return res.status(409).json({ error: `"${existing.name}" (${resolvedBranch}) is already connected.`, doc: existing });
  }

  const tree = await fetchRepoTree(meta.owner, meta.repo, resolvedBranch, resolvedSubpath);
  if (!tree.files.length) {
    return res.status(400).json({ error: 'No readable text or code files found at that GitHub location.' });
  }

  const name = resolvedSubpath ? `${meta.owner}/${meta.repo}/${resolvedSubpath}` : `${meta.owner}/${meta.repo}`;
  const doc = await Doc.create({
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

app.delete('/api/documents/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid document id.' });
  await Chunk.deleteMany({ docId: req.params.id });
  await Doc.findByIdAndDelete(req.params.id);
  res.status(204).end();
});

app.post('/api/ask', async (req, res) => {
  const { question, docId } = req.body;
  if (!question?.trim()) return res.status(400).json({ error: 'Type a question first.' });
  if (docId && !mongoose.isValidObjectId(docId)) return res.status(400).json({ error: 'Invalid document id.' });

  const selectedDoc = docId ? await Doc.findById(docId).lean() : null;
  if (docId && !selectedDoc) return res.status(404).json({ error: 'Selected item not found.' });

  if (selectedDoc?.sourceType === 'github') {
    const { sources, totalFiles } = await retrieveGitHubContext(question, selectedDoc);
    if (!sources.length) return res.json({ answer: NO_REPO_FILES_ANSWER, sources: [] });
    const prompt = buildRepoPrompt(question, selectedDoc.name, selectedDoc.branch, sources, totalFiles);
    const text = await answer(question, sources, { system: CODE_SYSTEM, prompt });
    return res.json({ answer: text, sources });
  }

  const sources = await retrieveSources(question, docId);
  if (!sources.length) return res.json({ answer: NO_MATCH_ANSWER, sources: [] });
  res.json({ answer: await answer(question, sources), sources });
});

app.post('/api/ask/stream', async (req, res) => {
  const { question, docId } = req.body;
  if (!question?.trim()) return res.status(400).json({ error: 'Type a question first.' });
  if (docId && !mongoose.isValidObjectId(docId)) return res.status(400).json({ error: 'Invalid document id.' });

  const selectedDoc = docId ? await Doc.findById(docId).lean() : null;
  if (docId && !selectedDoc) return res.status(404).json({ error: 'Selected item not found.' });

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
      send('status', { message: 'Searching document passages…' });
      sources = await retrieveSources(question, docId);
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

app.use((err, req, res, next) => {
  console.error(err);
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File too large. Maximum size is 10 MB.' });
  }
  res.status(err.status || 500).json({ error: err.message });
});

await mongoose.connect(process.env.MONGODB_URI);
const port = process.env.PORT || 4000;
app.listen(port, '127.0.0.1', () => console.log(`API on http://localhost:${port}`));
