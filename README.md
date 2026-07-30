# QuokkaDoc

> **AI with a smile.**

Upload documents. Search by meaning. Everything runs in your browser.

No account. No backend. No API keys. Your files never leave your device.

**https://quokkadoc.com**

---

## What it does

1. Click **upload** (PDF, TXT, or Markdown)
2. Text is extracted and split into **clean, non-overlapping chunks** in the browser
3. Each chunk is embedded from an **expanded window** (±context around the clean span) so boundary queries still match — classic small-to-big / sentence-window retrieval
4. Vectors + clean text are stored in **IndexedDB** on your machine (only the clean text is shown)
5. Search embeds your query (with BGE’s retrieval query prefix) and ranks with **hybrid scoring**: `0.5 × vector cosine + 0.5 × BM25` (keyword; BM25 runs on clean text)
6. Each hit shows neighboring clean chunks for context; open the full document and jump to any chunk

That’s it. Dead simple client-side vector search.

### Embedding model

Default is **[BAAI/bge-small-en-v1.5](https://huggingface.co/Xenova/bge-small-en-v1.5)** via Transformers.js — small enough to feel instant on a laptop, stronger than MiniLM on technical English (docs, science, code-ish text). Qwen3-0.6B was tried and dropped: similar search quality for this app, far higher cost.

|                    | MiniLM                    | **BGE-small (current)**    | Qwen3-0.6B (optional)                      |
| ------------------ | ------------------------- | -------------------------- | ------------------------------------------ |
| Repo               | `Xenova/all-MiniLM-L6-v2` | `Xenova/bge-small-en-v1.5` | `onnx-community/Qwen3-Embedding-0.6B-ONNX` |
| Params / dims      | ~22M / 384                | ~33M / 384                 | ~600M / 1024                               |
| First download     | ~20–30MB                  | ~20–40MB                   | hundreds of MB                             |
| Feel on M1 browser | near-instant              | near-instant               | minutes for large docs                     |

Queries use the BGE retrieval prefix: `Represent this sentence for searching relevant passages: …`. Documents are plain text. **Changing models invalidates existing vectors** — clear the library and re-upload.

---

## Privacy & persistence (no auth)

| Topic             | Behavior                                                                     |
| ----------------- | ---------------------------------------------------------------------------- |
| Where data lives  | This browser’s **IndexedDB** on this device                                  |
| Auth              | **None** — local storage _is_ the account                                    |
| Network           | Model weights download once from a CDN; **document content is not uploaded** |
| Other devices     | Not synced. Use **Export / Import** JSON to move a library                   |
| Cleared site data | Library is gone                                                              |
| Private browsing  | Often ephemeral                                                              |

On first successful upload we call `navigator.storage.persist()` so the browser is less likely to evict data under storage pressure.

### Why no SurrealDB (yet)?

SurrealDB **can** run embedded in the browser via WASM and persist to IndexedDB, and that path does **not** need multi-user auth for a single-device local DB. For v1 we keep a plain IndexedDB + cosine scan so the project stays tiny and readable. A Surreal-backed store can plug in later behind the same save/list/search surface.

---

## Stack

| Piece      | Choice                                           |
| ---------- | ------------------------------------------------ |
| UI         | Vanilla HTML / CSS / JS (ES modules)             |
| Build      | **None**                                         |
| Embeddings | Transformers.js + BGE-small-en-v1.5 (Web Worker) |
| PDF text   | PDF.js (CDN)                                     |
| Storage    | IndexedDB                                        |
| Hosting    | Cloudflare Pages (static)                        |

No Trunk, no bundler, no Node required to develop or ship.

---

## Local development

Serve the repo root over HTTP (ES modules and workers need a real origin, not `file://`). Prefer **Wrangler** so local matches Cloudflare Pages (`_headers`, project config).

```bash
# Recommended (uses wrangler.toml)
npx wrangler pages dev .
# or: npm run dev

# Alternatives
python3 -m http.server 8787
npx --yes serve -l 8787
```

Open the URL Wrangler prints (often http://127.0.0.1:8788).

If you see a **compatibility date** error (date newer than the workerd binary), lower `compatibility_date` in `wrangler.toml` or pass `--compatibility-date=YYYY-MM-DD`. A warning about `_redirects` SPA fallback (`/* → /index.html`) is normal in local dev and can be ignored.

First load downloads the BGE-small embedding model (~20–40MB). Later visits use the browser cache.

---

## Deploy to Cloudflare Pages

```bash
npx wrangler pages deploy . --project-name=quokkadoc
# or: npm run deploy
```

Or connect the GitHub repo in the dashboard:

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages**
2. Build command: _(empty)_ · Build output directory: `.`
3. Attach custom domain **quokkadoc.com** if you want

`_headers` sets sensible defaults (including `application/wasm`). `_redirects` is a SPA-style fallback for deep links on production Pages.

---

## Project layout

```
quokkadoc/
├── index.html              # App shell
├── css/styles.css
├── js/
│   ├── app.js              # UI + orchestration
│   ├── storage.js          # IndexedDB
│   ├── extract.js          # PDF / text extraction
│   ├── chunk.js            # Clean chunks + expanded embed windows
│   ├── search.js           # Hybrid BM25 + cosine similarity
│   ├── context.js          # Neighbor chunks / document windows
│   └── embed-client.js     # Worker bridge
├── workers/
│   └── embed.worker.js     # Transformers.js embeddings
├── _headers                # Cloudflare Pages headers
├── _redirects
├── LICENSE
└── README.md
```

---

## Roadmap (optional)

- [ ] Optional SurrealDB WASM store
- [ ] DOCX support
- [ ] OCR for scanned PDFs
- [x] WebGPU acceleration when available (embedding worker)
- [ ] Password-encrypted export

---

## License

MIT — see [LICENSE](./LICENSE).
