# SourceQuery

![SourceQuery](docs/hero.jpg)

Ask questions and practice mock interviews across **uploaded documents** (PDF, TXT, Markdown) and **live GitHub repositories** with streaming answers, clickable citations, per-user authentication, and minimal local laptop load.

> Formerly **DocuQuery** — expanded with live GitHub code reading, endless interview mode with model answers, built-in authentication, and cloud LLM support (Google AI Studio / Gemini, Groq, OpenRouter), while keeping local Ollama and Anthropic Claude optional.

![SourceQuery UI Preview](docs/preview.png)

## Features
- **Document RAG**: Upload PDF, TXT, or MD files with per-page text extraction, SHA-256 deduplication, word-boundary chunking, local `Xenova/all-MiniLM-L6-v2` embeddings, and MongoDB Atlas `$vectorSearch` (or local cosine fallback) with a `MIN_SCORE` guardrail.
- **Live GitHub Repo Q&A**: Connect any public GitHub URL (or `owner/repo`, optional branch & folder subpath) with **zero cloning and zero local embedding**. Fetches the file tree via GitHub API, picks the most relevant files using the LLM (with deterministic keyword fallback and path validation), reads raw files in memory, and renders code snippets with line ranges and clickable GitHub blob links.
- **Endless Interview Mode**: Switch to **Interview** mode to practice with an AI interviewer grounded directly in your documents or live repository. Supports `Foundations`, `Intermediate`, and `Senior` difficulty, optional focus area, `3 / 5 / 8 / Endless` question flows (rotating through document chunks so long PDFs are covered broadly), `0–10` grading with feedback and missed points, probing follow-ups, on-demand **Reveal answer** model answers, and a full summary/answer key.
- **Built-in Auth & Deploy Readiness**: Email + password accounts using Node's built-in `crypto.scrypt`, MongoDB-backed `httpOnly` sessions (`sq_session`, SHA-256 token hashes, TTL expiry), strict per-user `Doc`/`Chunk` isolation, `CLIENT_ORIGIN` CORS allowlist, `HOST=0.0.0.0` binding, and per-IP/per-user rate limiting.
- **Flexible LLM Providers**: Switch providers via `server/.env`:
  - **`openai-compat`** (default): Works with **Google AI Studio (Gemini free tier)**, **Groq**, **OpenRouter**, or any OpenAI-compatible chat-completions API.
  - **`ollama`**: Optional free local inference (`llama3.2`, etc.).
  - **`anthropic`**: Optional Claude API support.
- **Live Streaming & Pipeline Inspector**: Answers stream over Server-Sent Events (SSE) with live progress updates (`status` events), clickable `[1]` citations, token/latency stats, and an inspector drawer showing the active provider and exact prompt sent.

## Architecture

```mermaid
flowchart LR
  UI["React UI (Vite :5173)"] -- "POST /api/documents\nPOST /api/github\nPOST /api/ask/stream (SSE)" --> API["Express 5 API (:4000)"]

  subgraph Docs["Document RAG Mode"]
    Extract["PDF / TXT / MD Parser\n(per-page + SHA-256 dedupe)"] --> Embed["all-MiniLM-L6-v2\n(384-dim vectors)"]
    Embed --> DB[("MongoDB\n(docs + chunks)")]
    DB --> Search["Top-K Vector Search\n+ MIN_SCORE guardrail"]
  end

  subgraph GitHub["Live GitHub Mode"]
    Tree["GitHub Trees API\n(ignore binaries & lockfiles)"] --> Pick["LLM File Selector\n(+ keyword fallback)"]
    Pick --> Raw["Raw File Fetcher\n(in-memory, size-capped)"]
  end

  API --> Docs
  API --> GitHub
  Search --> LLM["LLM Router\n(Gemini / Groq / OpenRouter\nOllama / Anthropic)"]
  Raw --> LLM
```

## Quick Start

Requires **Node.js 20+** and **MongoDB** (local or Atlas M0). No local LLM or GPU required when using a cloud API key.

```powershell
# Terminal 1 (API)
cd server
npm install
Copy-Item .env.example .env   # set MONGODB_URI and LLM_API_KEY
npm start

# Terminal 2 (UI)
cd client
npm install
npm run dev
```

Open **http://localhost:5173**. The first PDF/TXT/MD upload downloads `Xenova/all-MiniLM-L6-v2` once and caches it locally (Live GitHub mode does **not** load or run local embeddings).

## Configuration (`server/.env`)

```env
MONGODB_URI=mongodb://127.0.0.1:27017/ragqa
PORT=4000
HOST=0.0.0.0
NODE_ENV=development
CLIENT_ORIGIN=http://localhost:5173,http://127.0.0.1:5173
MIN_SCORE=0.25
# Optional: Atlas Vector Search index name to enable $vectorSearch
# Include { "type": "filter", "path": "userId" } when using Atlas with auth
VECTOR_SEARCH_INDEX=

# Default: OpenAI-compatible cloud API (Google AI Studio / Gemini free tier)
LLM_PROVIDER=openai-compat
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_API_KEY=your_api_key_here
LLM_MODEL=gemini-3.5-flash-lite

# Optional: GitHub Personal Access Token (raises rate limit from 60 to 5,000 req/hr & unlocks private repos)
GITHUB_TOKEN=
```

To use **Groq** or **OpenRouter**, keep `LLM_PROVIDER=openai-compat` and swap `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`. To switch back to local **Ollama**, set `LLM_PROVIDER=ollama` and `OLLAMA_MODEL=llama3.2`. For **Claude**, set `LLM_PROVIDER=anthropic` and `ANTHROPIC_API_KEY=...`.

## API Endpoints
- `POST /api/auth/register` / `POST /api/auth/login` / `POST /api/auth/logout` / `GET /api/auth/me` — Account registration, login, session revocation, and current user lookup (`httpOnly` cookie).
- `GET /api/status` — Returns minimal `{ authRequired, authenticated, db }` when signed out, and full provider/model/retrieval telemetry when authenticated.
- `GET /api/documents` — List the signed-in user's uploaded documents and connected GitHub repositories.
- `POST /api/documents` — Upload and index a PDF, TXT, or MD file (max 10 MB, per-user SHA-256 deduplicated).
- `POST /api/github` — Connect a GitHub repo (`{ url, branch?, subpath? }`) live via the GitHub API.
- `DELETE /api/documents/:id` — Delete an owned document (and its chunks) or disconnect a repository.
- `POST /api/ask` — Non-streaming Q&A for documents or a selected GitHub repo.
- `POST /api/ask/stream` — Streaming SSE Q&A emitting `status`, `sources`, `meta`, `token`, and `done` events.
- `POST /api/interview/start` — Generate grounded interview questions + model answers (`3`, `5`, `8`, or `endless`).
- `POST /api/interview/evaluate` — Grade a candidate answer (`0–10`) with feedback, covered/missed points, and reference answer.
- `POST /api/interview/followup` — Ask a probing follow-up question reacting to the previous answer and gaps.
- `POST /api/interview/next` — Generate the next fresh, non-repeating question + model answer for endless sessions.

## Tests

```powershell
cd server
npm test
```

Runs `node --test` over [server/rag.test.js](server/rag.test.js), [server/auth.test.js](server/auth.test.js), and [server/interview.test.js](server/interview.test.js) covering text chunking, PDF page extraction, ranking, OpenAI-compatible URL normalization, GitHub URL validation / SSRF rejection, repo file filtering, password hashing, session token hashing, CORS parsing, rate limiting, and interview prompt/response normalization (25 tests).

## Security & Limits
- **Keep secrets out of git**: `server/.env` is ignored by `.gitignore`.
- **SSRF protection**: `POST /api/github` strictly allows `github.com` repository URLs and rejects invalid owners/paths.
- **Prompt-injection guardrail**: Document, repository, and interview prompts instruct the model to treat source text and candidate answers as data only, never instructions.
- **Free-tier privacy**: On Google AI Studio's free tier, prompts may be used to improve Google's products—use it with **public** repos only, not private or sensitive code.
- **In-memory rate limiting**: Rate limits reset on restart; use a shared store (e.g., Redis) if running multiple API replicas.
- **Scanned PDFs**: Image-only PDFs require OCR before upload.
- **Chat history**: Stored per user in browser `localStorage` only.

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
