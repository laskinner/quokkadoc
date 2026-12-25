/**
 * QuokkaDoc — main UI controller.
 * Upload → extract → embed in the browser → Odin library → search → chat.
 */

import {
  clearAll,
  deleteFile,
  deleteMark,
  exportLibrary,
  importLibrary,
  indexFileWithChunks,
  listAllChunks,
  listFiles,
  listMarks,
  searchChunks,
  getLibraryStatus,
  saveMark,
} from "./storage.js";
import { extractAndChunk, isSupportedFile } from "./extract.js";
import { chunksForFile, contextWindow } from "./context.js";
import { EmbedClient } from "./embed-client.js";
import { bindChat } from "./chat.js";

/** Neighbors shown around a hit in the results list. */
const RESULT_CONTEXT_RADIUS = 2;

/** @type {import("./storage.js").MarkColor[]} */
const MARK_COLORS = ["blue", "green", "yellow", "orange"];

const els = {
  fileInput: document.getElementById("file-input"),
  folderInput: document.getElementById("folder-input"),
  indexFolderBtn: document.getElementById("index-folder-btn"),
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
  themeToggle: document.getElementById("theme-toggle"),
  infoOpenBtn: document.getElementById("info-open-btn"),
  infoCloseBtn: document.getElementById("info-close-btn"),
  infoModal: document.getElementById("info-modal"),
  results: document.getElementById("results"),
  resultsEmpty: document.getElementById("results-empty"),
  resultsView: document.getElementById("results-view"),
  documentView: document.getElementById("document-view"),
  docBack: document.getElementById("doc-back"),
  docTitle: document.getElementById("doc-title"),
  docMeta: document.getElementById("doc-meta"),
  chunkSelector: document.getElementById("chunk-selector"),
  docReader: document.getElementById("doc-reader"),
  libraryView: document.getElementById("library-view"),
  markedView: document.getElementById("marked-view"),
  markedList: document.getElementById("marked-list"),
  markedEmpty: document.getElementById("marked-empty"),
  colorTabs: document.getElementById("color-tabs"),
  sidebarHeading: document.getElementById("sidebar-heading"),
  viewPills: document.querySelectorAll("[data-sidebar-view]"),
};

/** @type {import("./storage.js").StoredFile[]} */
let files = [];
/** @type {import("./storage.js").StoredChunk[]} */
let chunks = [];
/** @type {import("./search.js").SearchHit[]} */
let lastHits = [];
/** @type {Map<string, import("./storage.js").StoredMark>} chunkId → mark */
let marksByChunk = new Map();
/** Search hits whose five-chunk passage is folded. */
const collapsedResults = new Set();
let busy = false;

/** @type {{ fileId: string, focusChunkId: string | null, hitChunkIds: Set<string> } | null} */
let openDoc = null;

/** @type {"library" | "marked"} */
let sidebarView = "library";

/** Active color filters on the Marked list (all on by default). */
/** @type {Set<import("./storage.js").MarkColor>} */
let activeMarkColors = new Set(MARK_COLORS);

/** Chunk id whose color picker is open, if any. */
/** @type {string | null} */
let openMarkPickerId = null;

/** Prevent re-entrant paint loops between showResultsView ↔ renderFiles. */
let paintingFiles = false;

const THEME_STORAGE_KEY = "quokkadoc-theme";
const embedder = new EmbedClient();
/** @type {{ setLibraryBusy: (next: boolean) => void }} */
let chat = { setLibraryBusy() {} };

/** @type {"light" | "dark"} */
let theme = "light";

/**
 * @returns {"light" | "dark"}
 */
function getInitialTheme() {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

/**
 * @param {"light" | "dark"} nextTheme
 */
function applyTheme(nextTheme) {
  theme = nextTheme;
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(THEME_STORAGE_KEY, theme);

  const isDark = theme === "dark";
  if (els.themeToggle) {
    els.themeToggle.setAttribute("aria-pressed", String(isDark));
    els.themeToggle.setAttribute(
      "aria-label",
      isDark ? "Switch to light mode" : "Switch to dark mode",
    );
    els.themeToggle.title = isDark
      ? "Switch to light mode"
      : "Switch to dark mode";
  }

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta instanceof HTMLMetaElement) {
    themeMeta.content = isDark ? "#0d1424" : "#f3f6fb";
  }
}

/**
 * @param {boolean} open
 */
function setInfoModalOpen(open) {
  if (!els.infoModal) return;
  els.infoModal.hidden = !open;
  els.infoModal.classList.toggle("hidden", !open);
}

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
  if (els.folderInput) els.folderInput.disabled = next;
  if (els.indexFolderBtn) els.indexFolderBtn.disabled = next;
  els.clearAll.disabled = next || files.length === 0;
  els.exportBtn.disabled = next || files.length === 0;
  els.searchBtn.disabled = next || chunks.length === 0;
  els.searchInput.disabled = next || chunks.length === 0;
  chat.setLibraryBusy(next);
}

/**
 * Prefer preserving subdirectory structure when a folder is selected.
 * @param {File} file
 */
function displayNameForFile(file) {
  const relativePath =
    "webkitRelativePath" in file ? file.webkitRelativePath : "";
  return relativePath ? relativePath : file.name;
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

/**
 * Switch UI back to the search-results panel.
 * Does NOT call renderFiles by default — paint the list separately to avoid
 * mutual recursion if renderFiles ever needs to leave the document view.
 * @param {{ repaint?: boolean }} [opts]
 */
function showResultsView(opts = {}) {
  const repaint = opts.repaint !== false;
  openDoc = null;
  if (els.documentView) {
    els.documentView.hidden = true;
    els.documentView.classList.add("hidden");
  }
  if (els.resultsView) {
    els.resultsView.hidden = false;
    els.resultsView.classList.remove("hidden");
  }
  if (repaint) renderFiles();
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
 * Post-it page-marker control for a chunk (outline on hover, solid when marked).
 * @param {string} chunkId
 */
function pageMarkHtml(chunkId) {
  const mark = marksByChunk.get(chunkId);
  const isMarked = Boolean(mark);
  const isOpen = openMarkPickerId === chunkId;
  const colorAttr = mark ? ` data-color="${escapeHtml(mark.color)}"` : "";
  const classes = `page-mark${isMarked ? " is-marked" : ""}${isOpen ? " is-open" : ""}`;
  const title = isMarked ? `Remove ${mark.color} mark` : "Mark this passage";
  const swatches = MARK_COLORS.map(
    (c) =>
      `<button type="button" class="page-mark-swatch" data-color="${c}" data-mark-pick="${escapeHtml(chunkId)}" data-mark-color="${c}" title="Mark ${c}" aria-label="Mark ${c}"></button>`,
  ).join("");

  return `
    <div class="${classes}"${colorAttr} data-mark-host="${escapeHtml(chunkId)}">
      <button type="button" class="page-mark-toggle" data-mark-toggle="${escapeHtml(chunkId)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" aria-expanded="${isOpen}">
        <span class="page-mark-flag" aria-hidden="true"></span>
      </button>
      <div class="page-mark-picker" role="group" aria-label="Choose marker color">
        ${swatches}
      </div>
    </div>`;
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
      const marked = marksByChunk.has(chunk.id) ? " is-marked" : "";
      return `<button type="button" class="chunk-pill${active}${hit}${marked}" role="option" aria-selected="${chunk.id === activeChunkId}" data-chunk-id="${escapeHtml(chunk.id)}" title="Chunk ${chunk.index + 1}${chunk.page != null ? ` · page ${chunk.page}` : ""}">${chunk.index + 1}</button>`;
    })
    .join("");

  els.docReader.innerHTML = fileChunks
    .map((chunk) => {
      const active = chunk.id === activeChunkId ? " active" : "";
      const page = chunk.page != null ? ` · p.${chunk.page}` : "";
      const cite = citationForChunk(chunk.id);
      const label = cite
        ? `${citeBadge(cite)} Chunk ${chunk.index + 1}${page}`
        : `Chunk ${chunk.index + 1}${page}`;
      return `
        <article class="doc-chunk${active}" id="doc-chunk-${escapeHtml(chunk.id)}" data-chunk-id="${escapeHtml(chunk.id)}">
          ${pageMarkHtml(chunk.id)}
          <span class="chunk-label">${label}</span>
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
  if (paintingFiles) return;
  paintingFiles = true;
  try {
    // Empty library while a document is open: leave the reader without
    // re-entering via showResultsView (that path used to recurse forever).
    if (chunks.length === 0 && openDoc) {
      openDoc = null;
      if (els.documentView) {
        els.documentView.hidden = true;
        els.documentView.classList.add("hidden");
      }
      if (els.resultsView) {
        els.resultsView.hidden = false;
        els.resultsView.classList.remove("hidden");
      }
    }

    if (els.fileList) {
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
    }

    if (els.clearAll) els.clearAll.disabled = busy || files.length === 0;
    if (els.exportBtn) els.exportBtn.disabled = busy || files.length === 0;
    if (els.searchBtn) els.searchBtn.disabled = busy || chunks.length === 0;
    if (els.searchInput) els.searchInput.disabled = busy || chunks.length === 0;

    if (chunks.length === 0) {
      lastHits = [];
      if (els.results) els.results.innerHTML = "";
      if (els.resultsEmpty) {
        els.resultsEmpty.textContent = "Upload something, then search.";
      }
    }
  } finally {
    paintingFiles = false;
  }
}

/**
 * @param {import("./search.js").SearchHit} hit
 */
/**
 * @param {string} chunkId
 * @returns {number} 1-based citation, or 0 when this chunk was not sent to chat
 */
function citationForChunk(chunkId) {
  const index = lastHits.findIndex((hit) => hit.chunkId === chunkId);
  return index >= 0 ? index + 1 : 0;
}

function citeBadge(number) {
  return `<span class="cite-num" title="Citation [${number}]">[${number}]</span>`;
}

/**
 * @param {import("./search.js").SearchHit} hit
 * @param {number} cite 1-based passage number sent to chat
 */
function renderContextPreview(hit, cite) {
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
      const label = isMatch
        ? `${citeBadge(cite)} Match · Chunk ${chunk.index + 1}${page}`
        : `Chunk ${chunk.index + 1}${page}`;
      return `
        <div class="${cls}" data-open-chunk="${escapeHtml(chunk.id)}" data-file-id="${escapeHtml(hit.fileId)}">
          ${pageMarkHtml(chunk.id)}
          <span class="chunk-label">${label}</span>
          <span class="chunk-text">${escapeHtml(chunk.text)}</span>
        </div>`;
    })
    .join("");
}

/**
 * @param {"library" | "marked"} view
 */
function setSidebarView(view) {
  sidebarView = view;
  const isLibrary = view === "library";

  els.viewPills.forEach((btn) => {
    const active = btn.getAttribute("data-sidebar-view") === view;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  if (els.libraryView) {
    els.libraryView.hidden = !isLibrary;
    els.libraryView.classList.toggle("hidden", !isLibrary);
  }
  if (els.markedView) {
    els.markedView.hidden = isLibrary;
    els.markedView.classList.toggle("hidden", isLibrary);
  }

  if (els.sidebarHeading) {
    els.sidebarHeading.textContent = isLibrary
      ? "Upload, then search by meaning. Files stay on this device."
      : "Passages you flagged like Post-it page markers — click one to open the full document.";
  }

  if (!isLibrary) renderMarkedList();
}

function renderMarkedList() {
  if (!els.markedList) return;

  const visible = [...marksByChunk.values()]
    .filter((m) => activeMarkColors.has(m.color))
    .sort((a, b) => b.createdAt - a.createdAt);

  if (!visible.length) {
    els.markedList.innerHTML = "";
    if (els.markedEmpty) {
      els.markedEmpty.hidden = false;
      els.markedEmpty.classList.remove("hidden");
      els.markedEmpty.textContent = marksByChunk.size
        ? "No marks in the selected colors."
        : "No marked chunks yet.";
    }
    return;
  }

  if (els.markedEmpty) {
    els.markedEmpty.hidden = true;
    els.markedEmpty.classList.add("hidden");
  }

  els.markedList.innerHTML = visible
    .map((mark) => {
      const page = mark.page != null ? ` · p.${mark.page}` : "";
      const snippet =
        mark.text.length > 180 ? `${mark.text.slice(0, 180)}…` : mark.text;
      return `
        <li>
          <button type="button" class="marked-item" data-color="${escapeHtml(mark.color)}" data-open-mark-file="${escapeHtml(mark.fileId)}" data-open-mark-chunk="${escapeHtml(mark.chunkId)}" title="Open in document">
            <span class="mark-flag" aria-hidden="true"></span>
            <span class="mark-source">${escapeHtml(mark.fileName)}</span>
            <span class="mark-meta">Chunk ${mark.index + 1}${page}</span>
            <p class="mark-snippet">${escapeHtml(snippet)}</p>
          </button>
        </li>`;
    })
    .join("");
}

/**
 * Refresh mark controls in the live DOM without a full re-render when possible.
 * Falls back to re-rendering open doc / results when needed.
 */
function refreshMarkUi() {
  renderMarkedList();

  // Update all mark hosts currently in the DOM.
  document.querySelectorAll("[data-mark-host]").forEach((host) => {
    if (!(host instanceof HTMLElement)) return;
    const chunkId = host.getAttribute("data-mark-host");
    if (!chunkId) return;
    const mark = marksByChunk.get(chunkId);
    host.classList.toggle("is-marked", Boolean(mark));
    host.classList.toggle("is-open", openMarkPickerId === chunkId);
    if (mark) host.setAttribute("data-color", mark.color);
    else host.removeAttribute("data-color");
    const toggle = host.querySelector("[data-mark-toggle]");
    if (toggle instanceof HTMLElement) {
      const title = mark ? `Remove ${mark.color} mark` : "Mark this passage";
      toggle.setAttribute("title", title);
      toggle.setAttribute("aria-label", title);
      toggle.setAttribute(
        "aria-expanded",
        String(openMarkPickerId === chunkId),
      );
    }
  });

  // Chunk pills in the reader
  if (els.chunkSelector) {
    els.chunkSelector.querySelectorAll(".chunk-pill").forEach((btn) => {
      const id = btn.getAttribute("data-chunk-id");
      btn.classList.toggle("is-marked", Boolean(id && marksByChunk.has(id)));
    });
  }
}

/**
 * @param {string} chunkId
 * @param {import("./storage.js").MarkColor} color
 */
async function applyMark(chunkId, color) {
  const chunk = chunks.find((c) => c.id === chunkId);
  if (!chunk) {
    setStatus("That passage is not in the library.", "error");
    return;
  }

  /** @type {import("./storage.js").StoredMark} */
  const mark = {
    chunkId: chunk.id,
    fileId: chunk.fileId,
    fileName: chunk.fileName,
    index: chunk.index,
    text: chunk.text,
    page: chunk.page ?? null,
    color,
    createdAt: Date.now(),
  };

  await saveMark(mark);
  marksByChunk.set(chunkId, mark);
  openMarkPickerId = null;
  refreshMarkUi();
}

/**
 * @param {string} chunkId
 */
async function removeMarkForChunk(chunkId) {
  await deleteMark(chunkId);
  marksByChunk.delete(chunkId);
  openMarkPickerId = null;
  refreshMarkUi();
}

/**
 * Handle clicks on page-mark controls (toggle picker / remove / pick color).
 * @param {HTMLElement} target
 * @returns {Promise<boolean>} true if the event was handled
 */
async function handleMarkClick(target) {
  const swatch = target.closest("[data-mark-pick]");
  if (swatch instanceof HTMLElement) {
    const chunkId = swatch.getAttribute("data-mark-pick");
    const color = /** @type {import("./storage.js").MarkColor | null} */ (
      swatch.getAttribute("data-mark-color")
    );
    if (chunkId && color && MARK_COLORS.includes(color)) {
      try {
        await applyMark(chunkId, color);
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : "Could not save the mark.",
          "error",
        );
      }
      return true;
    }
  }

  const toggle = target.closest("[data-mark-toggle]");
  if (toggle instanceof HTMLElement) {
    const chunkId = toggle.getAttribute("data-mark-toggle");
    if (!chunkId) return true;

    if (marksByChunk.has(chunkId)) {
      try {
        await removeMarkForChunk(chunkId);
      } catch (err) {
        setStatus(
          err instanceof Error ? err.message : "Could not remove the mark.",
          "error",
        );
      }
      return true;
    }

    // Open / close color picker for this chunk only.
    openMarkPickerId = openMarkPickerId === chunkId ? null : chunkId;
    refreshMarkUi();
    return true;
  }

  return false;
}

/** @param {HTMLElement} fold */
function toggleResultFold(fold) {
  const key = fold.getAttribute("data-fold-result");
  const row = fold.closest(".result");
  if (!key || !(row instanceof HTMLElement)) return;
  const collapsed = !row.classList.contains("is-collapsed");
  row.classList.toggle("is-collapsed", collapsed);
  if (collapsed) collapsedResults.add(key);
  else collapsedResults.delete(key);
  fold.setAttribute("aria-expanded", String(!collapsed));
  fold.setAttribute(
    "aria-label",
    collapsed ? "Expand passage" : "Collapse passage",
  );
}

/** @param {import("./search.js").SearchHit} hit */
function resultKey(hit) {
  return `${hit.fileId}:${hit.chunkId}`;
}

function renderResults(hits) {
  lastHits = hits;
  // repaint:false — we only need the panel switch; list paint is below if needed.
  showResultsView({ repaint: true });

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
      const key = resultKey(hit);
      const collapsed = collapsedResults.has(key);
      const snippet = hit.text.replace(/\s+/g, " ").trim();
      const short =
        snippet.length > 160 ? `${snippet.slice(0, 160)}…` : snippet;
      return `
      <li class="result${collapsed ? " is-collapsed" : ""}" data-hit-index="${i}" data-result-key="${escapeHtml(key)}">
        <div class="result-head">
          <button type="button" class="chunk-fold" data-fold-result="${escapeHtml(key)}" aria-expanded="${collapsed ? "false" : "true"}" aria-label="${collapsed ? "Expand passage" : "Collapse passage"}">
            <span class="chunk-fold-icon" aria-hidden="true"></span>
          </button>
          <div class="result-source">${citeBadge(i + 1)} ${escapeHtml(hit.fileName)}</div>
          <div class="result-score" title="0.5 × vector + 0.5 × BM25">${(hit.score * 100).toFixed(1)}% hybrid</div>
          <p class="result-snippet">${escapeHtml(short)}</p>
          <div class="result-actions">
            <button type="button" class="btn ghost small" data-open-doc="${escapeHtml(hit.fileId)}" data-focus-chunk="${escapeHtml(hit.chunkId)}">
              View in document
            </button>
          </div>
        </div>
        <div class="context-block">
          ${renderContextPreview(hit, i + 1)}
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
  const [nextFiles, nextChunks, nextMarks] = await Promise.all([
    listFiles(),
    listAllChunks(),
    listMarks(),
  ]);
  files = nextFiles;
  chunks = nextChunks;
  marksByChunk = new Map(nextMarks.map((m) => [m.chunkId, m]));
  // Drop marks whose chunks no longer exist.
  for (const id of [...marksByChunk.keys()]) {
    if (!chunks.some((c) => c.id === id)) marksByChunk.delete(id);
  }
  renderFiles();
  renderMarkedList();
  if (lastHits.length) {
    renderResults(
      lastHits.filter((h) => chunks.some((c) => c.id === h.chunkId)),
    );
  } else if (openDoc) {
    const fileChunks = chunksForFile(chunks, openDoc.fileId);
    if (fileChunks.length) {
      renderDocumentReader(fileChunks, openDoc.focusChunkId);
    }
  }
}

/**
 * @param {FileList | File[]} fileList
 */
async function handleFiles(fileList, sourceLabel = "selection") {
  const all = [...fileList];
  const selected = all.filter(isSupportedFile);
  const skipped = all.length - selected.length;
  if (!selected.length) {
    setStatus(
      sourceLabel === "folder"
        ? "No supported files found in that folder. Use PDF, DOCX, TXT, or Markdown."
        : "Unsupported file type. Use PDF, DOCX, TXT, or Markdown.",
      "error",
    );
    return;
  }

  setBusy(true);
  setStatus("Preparing the browser embedding model…");

  try {
    await embedder.init((msg) => {
      if (msg.message) els.modelStatus.textContent = msg.message;
    });
    els.modelStatus.textContent = `Ready · ${embedder.modelId}`;
    setProgress(null);

    for (let i = 0; i < selected.length; i++) {
      const file = selected[i];
      const displayName = displayNameForFile(file);

      setStatus(`Extracting ${displayName}…`);
      const pieces = await extractAndChunk(file);
      const embedded = [];
      for (let c = 0; c < pieces.length; c++) {
        const piece = pieces[c];
        setStatus(`Embedding ${displayName} (${c + 1}/${pieces.length})…`);
        const vector = await embedder.embed(piece.embedText || piece.text, {
          isQuery: false,
        });
        embedded.push({ ...piece, embedding: Array.from(vector) });
        setProgress(
          (i + (c + 1) / Math.max(pieces.length, 1)) / selected.length,
        );
      }
      setStatus(`Saving ${displayName}…`);
      await indexFileWithChunks({
        name: displayName,
        type: file.type || "application/octet-stream",
        size: file.size,
        relativePath:
          "webkitRelativePath" in file && file.webkitRelativePath
            ? file.webkitRelativePath
            : displayName,
        pieces: embedded,
      });
      setProgress((i + 1) / selected.length);
    }

    await refreshFromDb();
    setProgress(null);
    setStatus(
      selected.length === 1
        ? `Added “${displayNameForFile(selected[0])}”. Ready to search${skipped ? ` (${skipped} unsupported skipped).` : "."}`
        : `Added ${selected.length} files. Ready to search${skipped ? ` (${skipped} unsupported skipped).` : "."}`,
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
    if (els.folderInput) els.folderInput.value = "";
  }
}

/** Search the library for a chat question and show those passages. */
async function retrieveForChat(query) {
  const q = query.trim();
  if (!q || !chunks.length) return [];
  await embedder.init((msg) => {
    if (msg.message) els.modelStatus.textContent = msg.message;
  });
  const queryEmbedding = Array.from(await embedder.embed(q, { isQuery: true }));
  const hits = await searchChunks(q, queryEmbedding, {
    topK: 8,
    minScore: 0.12,
    vectorWeight: 0.5,
    keywordWeight: 0.5,
  });
  renderResults(hits);
  return hits;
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
    const queryEmbedding = Array.from(
      await embedder.embed(q, { isQuery: true }),
    );
    const hits = await searchChunks(q, queryEmbedding, {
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
  els.themeToggle?.addEventListener("click", () => {
    applyTheme(theme === "dark" ? "light" : "dark");
  });

  els.infoOpenBtn?.addEventListener("click", () => {
    setInfoModalOpen(true);
  });

  els.infoCloseBtn?.addEventListener("click", () => {
    setInfoModalOpen(false);
  });

  els.infoModal?.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.getAttribute("data-info-close") === "true") {
      setInfoModalOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.infoModal && !els.infoModal.hidden) {
      setInfoModalOpen(false);
    }
  });

  // Library | Marked pill switcher
  els.viewPills.forEach((btn) => {
    btn.addEventListener("click", () => {
      const view = btn.getAttribute("data-sidebar-view");
      if (view === "library" || view === "marked") setSidebarView(view);
    });
  });

  // Color filter tabs on Marked view (toggle each color)
  els.colorTabs?.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const tab = target.closest("[data-color]");
    if (!(tab instanceof HTMLElement) || !tab.classList.contains("color-tab"))
      return;
    const color = /** @type {import("./storage.js").MarkColor | null} */ (
      tab.getAttribute("data-color")
    );
    if (!color || !MARK_COLORS.includes(color)) return;

    if (activeMarkColors.has(color)) {
      // Don't allow turning off the last color filter (empty always).
      if (activeMarkColors.size === 1) return;
      activeMarkColors.delete(color);
      tab.classList.remove("active");
      tab.setAttribute("aria-pressed", "false");
    } else {
      activeMarkColors.add(color);
      tab.classList.add("active");
      tab.setAttribute("aria-pressed", "true");
    }
    renderMarkedList();
  });

  // Marked list → open full document at that chunk
  els.markedList?.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const item = target.closest("[data-open-mark-file]");
    if (!(item instanceof HTMLElement)) return;
    const fileId = item.getAttribute("data-open-mark-file");
    const chunkId = item.getAttribute("data-open-mark-chunk");
    if (fileId) {
      openDocumentView(fileId, chunkId, hitIdsForFile(fileId));
    }
  });

  // Close color picker when clicking outside
  document.addEventListener("click", (e) => {
    if (!openMarkPickerId) return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest("[data-mark-host]")) return;
    openMarkPickerId = null;
    refreshMarkUi();
  });

  els.fileInput.addEventListener("change", () => {
    if (els.fileInput.files?.length) handleFiles(els.fileInput.files, "upload");
  });

  els.indexFolderBtn?.addEventListener("click", () => {
    if (busy) return;
    els.folderInput?.click();
  });

  els.folderInput?.addEventListener("change", () => {
    if (els.folderInput?.files?.length) {
      handleFiles(els.folderInput.files, "folder");
    }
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
    if (dt?.files?.length) handleFiles(dt.files, "upload");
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
    if (
      !confirm(
        "Delete all documents, embeddings, and marks from local library?",
      )
    )
      return;

    setBusy(true);
    try {
      await clearAll();
      lastHits = [];
      marksByChunk = new Map();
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
      a.download = `tulane-quokkadoc-export-${new Date().toISOString().slice(0, 10)}.json`;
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

  // Results: marks, open document from button or context chunk click
  els.results.addEventListener("click", async (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    if (await handleMarkClick(target)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const fold = target.closest("[data-fold-result]");
    if (fold instanceof HTMLElement) {
      e.preventDefault();
      e.stopPropagation();
      toggleResultFold(fold);
      return;
    }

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

  els.docReader.addEventListener("click", async (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    if (await handleMarkClick(target)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const article = target.closest("[data-chunk-id]");
    if (!(article instanceof HTMLElement)) return;
    // Ignore if they clicked a nested control without data-chunk-id on host only
    if (target.closest(".page-mark")) return;
    const chunkId = article.getAttribute("data-chunk-id");
    if (chunkId) scrollToChunk(chunkId, { highlight: false });
  });
}

async function boot() {
  applyTheme(getInitialTheme());
  chat = bindChat({ retrieve: retrieveForChat });
  wireEvents();
  try {
    const lib = await getLibraryStatus();
    els.modelStatus.textContent = `Library ready · ${lib.modelId}`;
    await refreshFromDb();
    if (files.length) {
      setStatus(
        `${files.length} file${files.length === 1 ? "" : "s"} in local library.`,
        "ok",
      );
    } else {
      setStatus("Ready — upload a document to begin.");
    }
  } catch (err) {
    console.error(err);
    setStatus(
      err instanceof Error ? err.message : "Could not open the library.",
      "error",
    );
    els.modelStatus.textContent = "Library unavailable";
  }
}

boot();
