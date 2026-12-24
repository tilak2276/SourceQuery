import 'dotenv/config';
import { createHash } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import mongoose from 'mongoose';
import { extractPages, chunkPages, embed, topK, answer, answerStream, buildPrompt, getOllamaStatus, SYSTEM } from './rag.js';

const Doc = mongoose.model('Doc', new mongoose.Schema({
  name: String,
  chunks: Number,
  hash: { type: String, index: true },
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

app.get('/api/status', async (req, res) => {
  const llm = await getOllamaStatus();
  res.json({
    ...llm,
    minScore: MIN_SCORE,
    retrievalMode: process.env.VECTOR_SEARCH_INDEX ? 'atlas-vector-search' : 'local-cosine',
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
  const doc = await Doc.create({ name: req.file.originalname, chunks: chunks.length, hash });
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
  const sources = await retrieveSources(question, docId);
  if (!sources.length) return res.json({ answer: NO_MATCH_ANSWER, sources: [] });
  res.json({ answer: await answer(question, sources), sources });
});

app.post('/api/ask/stream', async (req, res) => {
  const { question, docId } = req.body;
  if (!question?.trim()) return res.status(400).json({ error: 'Type a question first.' });
  if (docId && !mongoose.isValidObjectId(docId)) return res.status(400).json({ error: 'Invalid document id.' });

  const sources = await retrieveSources(question, docId);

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

  send('sources', sources);
  if (!sources.length) {
    send('meta', {
      model: process.env.OLLAMA_MODEL || 'llama3.2',
      system: SYSTEM,
      prompt: '(Skipped LLM call — no chunk passed MIN_SCORE)',
      shortCircuited: true,
    });
    send('token', { token: NO_MATCH_ANSWER });
    send('done', { shortCircuited: true, totalMs: 0 });
    return res.end();
  }

  send('meta', {
    model: process.env.LLM_PROVIDER === 'anthropic'
      ? process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5'
      : process.env.OLLAMA_MODEL || 'llama3.2',
    system: SYSTEM,
    prompt: buildPrompt(question, sources),
    shortCircuited: false,
  });

  try {
    const result = await answerStream(question, sources, token => send('token', { token }), controller.signal);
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
