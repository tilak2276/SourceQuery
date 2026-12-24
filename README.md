# RAG Document Q&A Assistant

Upload PDF, TXT, or Markdown files and ask questions. Answers **stream live** and include **clickable inline citations** with PDF page numbers pointing to the exact source passages.

Stack: **MongoDB (Atlas or local), Express 5, React 18 (Vite), Node.js 22+, Ollama (`llama3.2`), local MiniLM embeddings.**

![DocuQuery Preview](docs/preview.png)

## Architecture

```mermaid
flowchart LR
  UI["React UI (Vite :5173)"] -- "POST /api/documents\nPOST /api/ask/stream (SSE)" --> API["Express 5 API (:4000)"]
  API --> Extract["PDF / TXT / MD Parser\n(per-page text + SHA-256 dedupe)"]
  Extract --> Embed["Xenova/all-MiniLM-L6-v2\n(local 384-dim vectors)"]
  Embed --> DB[("MongoDB\n(docs + chunks)")]
  API --> Search["Top-K Vector Search\n(Atlas $vectorSearch or local cosine)\n+ MIN_SCORE guardrail"]
  Search --> LLM["Ollama :11434 (llama3.2)\n(streaming NDJSON)"]
```

## How it works
1. **Upload & Index (`POST /api/documents`)**: Computes a SHA-256 hash to block duplicates (`409`), extracts text per page (`new Uint8Array(file.buffer)` for reliable `pdf-parse` handling), splits into ~800-char word-aligned chunks with 150-char overlap, embeds locally with `all-MiniLM-L6-v2`, and saves `Doc` + `Chunk` records (rolling back `Doc` if chunk insertion fails).
2. **Retrieve**: Embeds the question and fetches the top 5 chunks via **MongoDB Atlas Vector Search** (when `VECTOR_SEARCH_INDEX` is set) or local cosine similarity fallback.
3. **Guardrail (`MIN_SCORE`)**: Weak matches below `MIN_SCORE` (default `0.25`) return immediately without calling the LLM.
4. **Stream & Cite (`POST /api/ask/stream`)**: Streams tokens over Server-Sent Events (SSE) from Ollama (`stream: true`) with a prompt-injection guardrail instructing the model to treat source text as data only. Clicking `[1]` in the answer expands and highlights the matching passage (with its PDF page number).

## Run it
Requires Node 20+, MongoDB (local or Atlas M0), and Ollama (`ollama pull llama3.2`).

```powershell
# Terminal 1 (API)
cd server
npm install
Copy-Item .env.example .env   # set MONGODB_URI (append /ragqa)
npm start

# Terminal 2 (UI)
cd client
npm install
npm run dev
```

Open **http://localhost:5173**. The first upload downloads `Xenova/all-MiniLM-L6-v2` once and caches it locally.

## Tests

```powershell
cd server
npm test
```

Runs `node --test` over [server/rag.test.js](server/rag.test.js) (chunking, word-boundary overlap, page tracking, ranking, multi-page PDF parsing, and extension validation).

## Optional: Enable MongoDB Atlas Vector Search
Create a Vector Search index on the `chunks` collection in Atlas:

```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 384, "similarity": "cosine" },
    { "type": "filter", "path": "docId" }
  ]
}
```

Then set `VECTOR_SEARCH_INDEX=<your-index-name>` in `server/.env`. If unset or unavailable, the API automatically falls back to local cosine similarity.

## Limits
- No login: add authentication and per-user document scoping before deploying publicly.
- Scanned/image-only PDFs need OCR first.
- Chat history is stored in browser `localStorage` only.
