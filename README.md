# QuokkaDoc

> **AI with a smile.**

Upload documents. Search by meaning. Everything runs in your browser.

No account. No backend. No API keys. Your files never leave your device.

**https://quokkadoc.com**

---

## What it does

1. Click **upload** (PDF, TXT, or Markdown)
2. Text is extracted and split into chunks in the browser
3. Each chunk is embedded with a local model ([Transformers.js](https://huggingface.co/docs/transformers.js) + `Xenova/all-MiniLM-L6-v2`)
4. Vectors + text are stored in **IndexedDB** on your machine
5. Search embeds your query and ranks with **hybrid scoring**: `0.5 × vector cosine + 0.5 × BM25` (keyword)
6. Each hit shows neighboring chunks for context; open the full document and jump to any chunk

That’s it. Dead simple client-side vector search.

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

| Piece      | Choice                               |
| ---------- | ------------------------------------ |
| UI         | Vanilla HTML / CSS / JS (ES modules) |
| Build      | **None**                             |
| Embeddings | Transformers.js in a Web Worker      |
| PDF text   | PDF.js (CDN)                         |
| Storage    | IndexedDB                            |
| Hosting    | Cloudflare Pages (static)            |

No Trunk, no bundler, no Node required to develop or ship.

---

## Local development

Serve the repo root over HTTP (ES modules and workers need a real origin, not `file://`).

```bash
# Python
python3 -m http.server 8787

# or Node
npx --yes serve -l 8787
```

Open http://localhost:8787

First load downloads the embedding model (~20–30MB). Later visits use the browser cache.

---

## Deploy to Cloudflare Pages

1. Push this repo to GitHub
2. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → connect the repo
3. Build settings:
   - **Build command:** _(leave empty)_
   - **Build output directory:** `/` (or `.`)
4. Attach custom domain **quokkadoc.com**

Or with Wrangler from a machine that has it:

```bash
npx wrangler pages deploy . --project-name=quokkadoc
```

`_headers` sets sensible defaults (including `application/wasm`). `_redirects` falls back unknown paths to `index.html` without shadowing real assets.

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
│   ├── chunk.js            # Chunking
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
- [ ] WebGPU acceleration when available
- [ ] Password-encrypted export

---

## License

MIT — see [LICENSE](./LICENSE).
