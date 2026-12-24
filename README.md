# QuokkaDoc

Upload documents. Search by meaning. Ask Gemini or xAI about the passages you just found.

Everything except that chat call stays in the browser. There is no account and no server. The library is an Odin program compiled to WebAssembly, with SQLite inside the module. Embeddings are BGE-small, running in a Web Worker. The SQLite snapshot is stored in IndexedDB.

**https://quokkadoc.com** is the public site. This tree is the app that replaces it. Deploy when you are ready. This change is not deployed yet.

## What it does

1. Upload a PDF, DOCX, TXT, or Markdown file, or index a folder.
2. The browser extracts text, chunks it, and embeds each chunk with BGE-small.
3. The Odin engine stores the chunks and vectors in SQLite and ranks a search with hybrid scoring: `0.5 × cosine + 0.5 × BM25`.
4. Chat sends the question and those hits to Grok. Sign in with your Grok account. There is no API key. The session stays in this browser.

Sign-in is the same xAI account flow Zed uses. The browser cannot call `auth.x.ai` directly, so `npm start` (and, when you deploy, the Pages functions under `functions/auth/xai/`) forwards that sign-in. A plain static file server will not complete it.

Gemini stays in the provider list. Google does not let a third-party website sign in to a Gemini plan, so that choice does not send chat.

## Build the engine

Requires the Odin compiler, `clang`, and Homebrew `llvm` and `lld` (`wasm-ld`).

```bash
npm run build:engine
npm start
```

Open http://127.0.0.1:8787

## License

MIT
