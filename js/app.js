/**
 * QuokkaDoc — main UI controller.
 * Upload → extract → embed → IndexedDB → search → document context.
 */

import {
  clearAll,
  deleteFile,
  exportLibrary,
  importLibrary,
  listAllChunks,
  listFiles,
  requestPersistentStorage,
  saveFileWithChunks,
} from "./storage.js";
import { extractAndChunk, isSupportedFile } from "./extract.js";
import { hybridSearch } from "./search.js";
import { chunksForFile, contextWindow } from "./context.js";
import { EmbedClient } from "./embed-client.js";

/** Neighbors shown around a hit in the results list. */
const RESULT_CONTEXT_RADIUS = 2;

const embedder = new EmbedClient();

const els = {
  fileInput: document.getElementById("file-input"),
  dropzone: document.getElementById("dropzone"),
  status: document.getElementById("status"),
  progress: document.getElementById("progress"),
  progressBar: document.getElementById("progress-bar"),
  fileList: document.getElementById("file-list"),
  clearAll: document.getElementById("clear-all"),
  exportBtn: document.getElementById("export-btn"),
  importInput: document.getElementById("import-input"),
  searchForm: document.getElementById("search-form"),
  searchInput: document.getElementById("search-input"),
  searchBtn: document.getElementById("search-btn"),
  modelStatus: document.getElementById("model-status"),
  results: document.getElementById("results"),
  resultsEmpty: document.getElementById("results-empty"),
  resultsView: document.getElementById("results-view"),
  documentView: document.getElementById("document-view"),
  docBack: document.getElementById("doc-back"),
  docTitle: document.getElementById("doc-title"),
  docMeta: document.getElementById("doc-meta"),
  chunkSelector: document.getElementById("chunk-selector"),
  docReader: document.getElementById("doc-reader"),
};

/** @type {import("./storage.js").StoredFile[]} */
let files = [];
/** @type {import("./storage.js").StoredChunk[]} */
let chunks = [];
/** @type {import("./search.js").SearchHit[]} */
let lastHits = [];
let busy = false;

/** @type {{ fileId: string, focusChunkId: string | null, hitChunkIds: Set<string> } | null} */
let openDoc = null;

function setStatus(message, kind = "") {
  els.status.textContent = message;
  els.status.className = `status${kind ? ` ${kind}` : ""}`;
}

function setProgress(ratio) {
  if (ratio == null) {
    els.progress.classList.add("hidden");
    els.progress.setAttribute("aria-hidden", "true");
    els.progressBar.style.width = "0%";
    return;
  }

  els.progress.classList.remove("hidden");
  els.progress.setAttribute("aria-hidden", "false");
  els.progressBar.style.width = `${Math.max(0, Math.min(100, ratio * 100))}%`;
}

function setBusy(next) {
  busy = next;
  els.fileInput.disabled = next;
  els.clearAll.disabled = next || files.length === 0;
  els.exportBtn.disabled = next || files.length === 0;
  els.searchBtn.disabled = next || chunks.length === 0;
  els.searchInput.disabled = next || chunks.length === 0;
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showResultsView() {
  openDoc = null;
  els.documentView.hidden = true;
  els.documentView.classList.add("hidden");
  els.resultsView.hidden = false;
  els.resultsView.classList.remove("hidden");
  renderFiles();
}

/**
 * Open full document reader and scroll to a chunk.
 * @param {string} fileId
 * @param {string | null} focusChunkId
 * @param {Iterable<string>} [hitChunkIds]
 */
function openDocumentView(fileId, focusChunkId = null, hitChunkIds = []) {
  const file = files.find((f) => f.id === fileId);
  const fileChunks = chunksForFile(chunks, fileId);
  if (!file || !fileChunks.length) {
    setStatus("Could not open that document.", "error");
    return;
  }

  openDoc = {
    fileId,
    focusChunkId,
    hitChunkIds: new Set(hitChunkIds),
  };

  els.resultsView.hidden = true;
  els.resultsView.classList.add("hidden");
  els.documentView.hidden = false;
  els.documentView.classList.remove("hidden");

  els.docTitle.textContent = file.name;
  els.docMeta.textContent = `${fileChunks.length} chunks · ${formatBytes(file.size)}`;

  renderDocumentReader(fileChunks, focusChunkId);
  renderFiles();

  // Scroll after paint so layout is ready.
  requestAnimationFrame(() => {
    const targetId = focusChunkId ?? fileChunks[0]?.id;
    if (targetId) scrollToChunk(targetId, { highlight: true });
  });
}

/**
 * @param {import("./storage.js").StoredChunk[]} fileChunks
 * @param {string | null} activeChunkId
 */
function renderDocumentReader(fileChunks, activeChunkId) {
  const hitIds = openDoc?.hitChunkIds ?? new Set();

  els.chunkSelector.innerHTML = fileChunks
    .map((chunk) => {
      const active = chunk.id === activeChunkId ? " active" : "";
      const hit = hitIds.has(chunk.id) ? " is-hit" : "";
      return `<button type="button" class="chunk-pill${active}${hit}" role="option" aria-selected="${chunk.id === activeChunkId}" data-chunk-id="${escapeHtml(chunk.id)}" title="Chunk ${chunk.index + 1}${chunk.page != null ? ` · page ${chunk.page}` : ""}">${chunk.index + 1}</button>`;
    })
    .join("");

  els.docReader.innerHTML = fileChunks
    .map((chunk) => {
      const active = chunk.id === activeChunkId ? " active" : "";
      const page = chunk.page != null ? ` · p.${chunk.page}` : "";
      return `
        <article class="doc-chunk${active}" id="doc-chunk-${escapeHtml(chunk.id)}" data-chunk-id="${escapeHtml(chunk.id)}">
          <span class="chunk-label">Chunk ${chunk.index + 1}${page}</span>
          <p class="chunk-text">${escapeHtml(chunk.text)}</p>
        </article>`;
    })
    .join("");
}

/**
 * @param {string} chunkId
 * @param {{ highlight?: boolean }} [opts]
 */
function scrollToChunk(chunkId, opts = {}) {
  if (openDoc) openDoc.focusChunkId = chunkId;

  // Update active states without full re-render of text (keep scroll stable).
  els.chunkSelector.querySelectorAll(".chunk-pill").forEach((btn) => {
    const active = btn.getAttribute("data-chunk-id") === chunkId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  els.docReader.querySelectorAll(".doc-chunk").forEach((el) => {
    el.classList.toggle("active", el.getAttribute("data-chunk-id") === chunkId);
  });

  const el = document.getElementById(`doc-chunk-${chunkId}`);
  if (el) {
    el.scrollIntoView({
      behavior: "smooth",
      block: opts.highlight ? "center" : "nearest",
    });
  }
}

function renderFiles() {
  els.fileList.innerHTML = files
    .map((file) => {
      const active = openDoc?.fileId === file.id ? " active" : "";
      return `
      <li class="file-item${active}" data-id="${escapeHtml(file.id)}" data-open-file="${escapeHtml(file.id)}" tabindex="0" role="button" title="Open document">
        <div class="name">${escapeHtml(file.name)}</div>
        <button type="button" class="remove" data-remove="${escapeHtml(file.id)}" aria-label="Remove ${escapeHtml(file.name)}">Remove</button>
        <div class="meta">${file.chunkCount} chunks · ${formatBytes(file.size)} · ${new Date(file.createdAt).toLocaleString()}</div>
      </li>`;
    })
    .join("");

  els.clearAll.disabled = busy || files.length === 0;
  els.exportBtn.disabled = busy || files.length === 0;
  els.searchBtn.disabled = busy || chunks.length === 0;
  els.searchInput.disabled = busy || chunks.length === 0;

  if (chunks.length === 0) {
    lastHits = [];
    els.results.innerHTML = "";
    els.resultsEmpty.textContent = "Upload something, then search.";
    showResultsView();
  }
}

/**
 * @param {import("./search.js").SearchHit} hit
 */
function renderContextPreview(hit) {
  const fileChunks = chunksForFile(chunks, hit.fileId);
  const { before, center, after } = contextWindow(
    fileChunks,
    hit.index,
    RESULT_CONTEXT_RADIUS,
  );

  /** @type {{ chunk: import("./storage.js").StoredChunk, isMatch: boolean }[]} */
  const rows = [
    ...before.map((chunk) => ({ chunk, isMatch: false })),
    ...(center
      ? [{ chunk: center, isMatch: true }]
      : [
          {
            chunk: {
              id: hit.chunkId,
              index: hit.index,
              text: hit.text,
              page: hit.page,
              fileId: hit.fileId,
              fileName: hit.fileName,
              embedding: [],
            },
            isMatch: true,
          },
        ]),
    ...after.map((chunk) => ({ chunk, isMatch: false })),
  ];

  return rows
    .map(({ chunk, isMatch }) => {
      const page = chunk.page != null ? ` · p.${chunk.page}` : "";
      const cls = isMatch ? "context-chunk is-match" : "context-chunk";
      return `
        <p class="${cls}" data-open-chunk="${escapeHtml(chunk.id)}" data-file-id="${escapeHtml(hit.fileId)}" title="Open in document">
          <span class="chunk-label">${isMatch ? "Match · " : ""}Chunk ${chunk.index + 1}${page}</span>${escapeHtml(chunk.text)}
        </p>`;
    })
    .join("");
}

/**
 * @param {import("./search.js").SearchHit[]} hits
 */
function renderResults(hits) {
  lastHits = hits;
  showResultsView();

  if (!hits.length) {
    els.results.innerHTML = "";
    els.resultsEmpty.textContent =
      "No matches above the similarity threshold. Try different wording.";
    return;
  }

  els.results.innerHTML = hits
    .map((hit, i) => {
      const fileChunks = chunksForFile(chunks, hit.fileId);
      const total = fileChunks.length || "?";
      const vectorPct = ((hit.vectorScore ?? 0) * 100).toFixed(0);
      const keywordPct = ((hit.keywordScore ?? 0) * 100).toFixed(0);
      const keywordNote =
        (hit.bm25Raw ?? 0) > 0 ? ` · keyword hit` : ` · semantic only`;
      return `
      <li class="result" data-hit-index="${i}">
        <div class="result-head">
          <div class="result-source">${escapeHtml(hit.fileName)}</div>
          <div class="result-score" title="0.5 × vector + 0.5 × BM25">${(hit.score * 100).toFixed(1)}% hybrid</div>
          <div class="result-actions">
            <button type="button" class="btn ghost small" data-open-doc="${escapeHtml(hit.fileId)}" data-focus-chunk="${escapeHtml(hit.chunkId)}">
              View in document
            </button>
          </div>
        </div>
        <div class="context-block">
          ${renderContextPreview(hit)}
        </div>
        <p class="result-meta">
          Chunk ${hit.index + 1} of ${total}
          · vector ${vectorPct}% · keyword ${keywordPct}%${keywordNote}
          · ±${RESULT_CONTEXT_RADIUS} neighbors
          · click any chunk or “View in document” for the full file
        </p>
      </li>`;
    })
    .join("");
}

async function refreshFromDb() {
  files = await listFiles();
  chunks = await listAllChunks();
  renderFiles();
  if (lastHits.length) {
    // Re-bind previews after library changes when possible.
    renderResults(
      lastHits.filter((h) => chunks.some((c) => c.id === h.chunkId)),
    );
  }
}

/**
 * @param {FileList | File[]} fileList
 */
async function handleFiles(fileList) {
  const selected = [...fileList].filter(isSupportedFile);
  if (!selected.length) {
    setStatus("Unsupported file type. Use PDF, TXT, or Markdown.", "error");
    return;
  }

  setBusy(true);
  setStatus("Preparing embedding model…");

  try {
    await embedder.init((msg) => {
      if (msg.type === "progress" && typeof msg.progress === "number") {
        setProgress(msg.progress);
        els.modelStatus.textContent = `Downloading model… ${Math.round(msg.progress * 100)}%`;
      } else if (msg.message) {
        els.modelStatus.textContent = msg.message;
      }
    });
    els.modelStatus.textContent = `Ready · ${embedder.modelId}`;
    setProgress(null);

    for (const file of selected) {
      setStatus(`Extracting ${file.name}…`);
      const pieces = await extractAndChunk(file);

      setStatus(`Embedding ${file.name} (${pieces.length} chunks)…`);
      const embeddings = await embedder.embedMany(
        pieces.map((p) => p.text),
        (done, total) => {
          setProgress(done / total);
          setStatus(`Embedding ${file.name}… ${done}/${total}`);
        },
      );

      const fileId = crypto.randomUUID();
      const storedFile = {
        id: fileId,
        name: file.name,
        type: file.type || "application/octet-stream",
        size: file.size,
        chunkCount: pieces.length,
        createdAt: Date.now(),
      };

      const storedChunks = pieces.map((piece, i) => ({
        id: crypto.randomUUID(),
        fileId,
        fileName: file.name,
        index: piece.index,
        text: piece.text,
        page: piece.page,
        embedding: embeddings[i],
      }));

      await saveFileWithChunks(storedFile, storedChunks);
    }

    await requestPersistentStorage();
    await refreshFromDb();
    setProgress(null);
    setStatus(
      selected.length === 1
        ? `Added “${selected[0].name}”. Ready to search.`
        : `Added ${selected.length} files. Ready to search.`,
      "ok",
    );
  } catch (err) {
    console.error(err);
    setProgress(null);
    setStatus(err instanceof Error ? err.message : String(err), "error");
    els.modelStatus.textContent = "Model error — try refreshing the page.";
  } finally {
    setBusy(false);
    els.fileInput.value = "";
  }
}

async function handleSearch(query) {
  const q = query.trim();
  if (!q) return;
  if (!chunks.length) {
    setStatus("Upload a document first.", "error");
    return;
  }

  setBusy(true);
  setStatus("Searching…");

  try {
    await embedder.init((msg) => {
      if (msg.message) els.modelStatus.textContent = msg.message;
    });
    els.modelStatus.textContent = `Ready · ${embedder.modelId}`;

    const queryEmbedding = await embedder.embed(q);
    // Hybrid: 50% cosine vector + 50% normalized BM25 keyword score.
    const hits = hybridSearch(queryEmbedding, q, chunks, {
      topK: 8,
      minScore: 0.12,
      vectorWeight: 0.5,
      keywordWeight: 0.5,
    });
    renderResults(hits);
    const keywordHits = hits.filter((h) => (h.bm25Raw ?? 0) > 0).length;
    setStatus(
      hits.length
        ? `Found ${hits.length} result${hits.length === 1 ? "" : "s"} (${keywordHits} with keyword overlap).`
        : "No strong matches.",
      hits.length ? "ok" : "",
    );
  } catch (err) {
    console.error(err);
    setStatus(err instanceof Error ? err.message : String(err), "error");
  } finally {
    setBusy(false);
  }
}

/**
 * Collect hit chunk ids for a file from the last search (for markers in the reader).
 * @param {string} fileId
 */
function hitIdsForFile(fileId) {
  return lastHits.filter((h) => h.fileId === fileId).map((h) => h.chunkId);
}

function wireEvents() {
  els.fileInput.addEventListener("change", () => {
    if (els.fileInput.files?.length) handleFiles(els.fileInput.files);
  });

  ["dragenter", "dragover"].forEach((type) => {
    els.dropzone.addEventListener(type, (e) => {
      e.preventDefault();
      els.dropzone.classList.add("dragover");
    });
  });

  ["dragleave", "drop"].forEach((type) => {
    els.dropzone.addEventListener(type, (e) => {
      e.preventDefault();
      els.dropzone.classList.remove("dragover");
    });
  });

  els.dropzone.addEventListener("drop", (e) => {
    const dt = e.dataTransfer;
    if (dt?.files?.length) handleFiles(dt.files);
  });

  els.fileList.addEventListener("click", async (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    const removeId = target.getAttribute("data-remove");
    if (removeId) {
      e.stopPropagation();
      if (busy) return;
      setBusy(true);
      try {
        await deleteFile(removeId);
        if (openDoc?.fileId === removeId) showResultsView();
        await refreshFromDb();
        setStatus("Removed file.", "ok");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), "error");
      } finally {
        setBusy(false);
      }
      return;
    }

    const openId =
      target.getAttribute("data-open-file") ||
      target.closest("[data-open-file]")?.getAttribute("data-open-file");
    if (openId) {
      openDocumentView(openId, null, hitIdsForFile(openId));
    }
  });

  els.fileList.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const openId = target.getAttribute("data-open-file");
    if (!openId) return;
    e.preventDefault();
    openDocumentView(openId, null, hitIdsForFile(openId));
  });

  els.clearAll.addEventListener("click", async () => {
    if (busy || !files.length) return;
    if (!confirm("Delete all documents and embeddings from this browser?"))
      return;

    setBusy(true);
    try {
      await clearAll();
      lastHits = [];
      await refreshFromDb();
      els.results.innerHTML = "";
      showResultsView();
      setStatus("Library cleared.", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  });

  els.exportBtn.addEventListener("click", async () => {
    try {
      const payload = await exportLibrary();
      const blob = new Blob([JSON.stringify(payload)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `quokkadoc-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("Export downloaded.", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "error");
    }
  });

  els.importInput.addEventListener("change", async () => {
    const file = els.importInput.files?.[0];
    if (!file) return;

    setBusy(true);
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      await importLibrary(payload);
      await refreshFromDb();
      setStatus("Import complete.", "ok");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
      els.importInput.value = "";
    }
  });

  els.searchForm.addEventListener("submit", (e) => {
    e.preventDefault();
    handleSearch(els.searchInput.value);
  });

  // Results: open document from button or context chunk click
  els.results.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    const openDocBtn = target.closest("[data-open-doc]");
    if (openDocBtn instanceof HTMLElement) {
      const fileId = openDocBtn.getAttribute("data-open-doc");
      const focus = openDocBtn.getAttribute("data-focus-chunk");
      if (fileId) openDocumentView(fileId, focus, hitIdsForFile(fileId));
      return;
    }

    const openChunk = target.closest("[data-open-chunk]");
    if (openChunk instanceof HTMLElement) {
      const chunkId = openChunk.getAttribute("data-open-chunk");
      const fileId = openChunk.getAttribute("data-file-id");
      if (fileId && chunkId)
        openDocumentView(fileId, chunkId, hitIdsForFile(fileId));
    }
  });

  els.docBack.addEventListener("click", () => {
    showResultsView();
    if (lastHits.length) renderResults(lastHits);
  });

  els.chunkSelector.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const chunkId = target.getAttribute("data-chunk-id");
    if (chunkId) scrollToChunk(chunkId, { highlight: true });
  });

  els.docReader.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const article = target.closest("[data-chunk-id]");
    if (!(article instanceof HTMLElement)) return;
    const chunkId = article.getAttribute("data-chunk-id");
    if (chunkId) scrollToChunk(chunkId, { highlight: false });
  });
}

async function boot() {
  wireEvents();
  try {
    await refreshFromDb();
    if (files.length) {
      setStatus(
        `${files.length} file${files.length === 1 ? "" : "s"} in this browser.`,
        "ok",
      );
    } else {
      setStatus("Ready — upload a document to begin.");
    }
  } catch (err) {
    console.error(err);
    setStatus("Could not open local storage.", "error");
  }

  embedder
    .init((msg) => {
      if (msg.type === "progress" && typeof msg.progress === "number") {
        els.modelStatus.textContent = `Downloading model… ${Math.round(msg.progress * 100)}%`;
      } else if (msg.message) {
        els.modelStatus.textContent = msg.message;
      }
    })
    .then(() => {
      els.modelStatus.textContent = `Ready · ${embedder.modelId}`;
    })
    .catch((err) => {
      console.warn("Background model load failed:", err);
      els.modelStatus.textContent =
        "Model will load on first upload or search.";
    });
}

boot();
