/**
 * Odin library running as js_wasm32. SQLite lives inside the module.
 * The serialized database is kept in IndexedDB so a refresh restores it.
 */

const SNAPSHOT_DB = "quokkadoc";
const SNAPSHOT_STORE = "library";
const SNAPSHOT_KEY = "sqlite";
// The previous app used this same database at version 2. Requesting a lower
// version throws VersionError, so new opens stay at or above that.
const SNAPSHOT_VERSION = 3;

let exportsRef = null;
let ctx = 0;

function memory() {
  return exportsRef.memory;
}

function call(name, args) {
  const fn = exportsRef[name];
  if (typeof fn !== "function") {
    throw new Error(`Engine export ${name} is missing.`);
  }
  return fn(...args, ctx);
}

function readResult() {
  const ptr = call("qd_result_ptr", []);
  const len = call("qd_result_len", []);
  if (!ptr || !len) return null;
  const bytes = new Uint8Array(memory().buffer, ptr, len);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text);
}

function openDatabase(version) {
  return new Promise((resolve, reject) => {
    const req =
      version == null
        ? indexedDB.open(SNAPSHOT_DB)
        : indexedDB.open(SNAPSHOT_DB, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("Could not open the library database."));
  });
}

async function openSnapshotDb() {
  const probe = await openDatabase();
  const version = Math.max(probe.version, SNAPSHOT_VERSION);
  probe.close();
  if (probe.version === version) return openDatabase(version);
  return openDatabase(version);
}

function readStore(db, name) {
  return new Promise((resolve, reject) => {
    if (!db.objectStoreNames.contains(name)) {
      resolve([]);
      return;
    }
    const tx = db.transaction(name, "readonly");
    const req = tx.objectStore(name).getAll();
    req.onsuccess = () => resolve(req.result ?? []);
    req.onerror = () => reject(req.error);
  });
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function pageField(record) {
  return typeof record.page === "number" && Number.isFinite(record.page)
    ? { page: record.page }
    : {};
}

function embeddingOf(value) {
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (Array.isArray(value)) return value.filter((n) => typeof n === "number");
  return [];
}

/** Documents saved by the previous IndexedDB app, before the SQLite snapshot. */
async function readLegacyLibrary(db) {
  if (
    !db.objectStoreNames.contains("files") ||
    !db.objectStoreNames.contains("chunks")
  ) {
    return null;
  }
  const files = await readStore(db, "files");
  const chunks = await readStore(db, "chunks");
  const marks = await readStore(db, "marks");
  if (files.length === 0 && chunks.length === 0) return null;
  return {
    files: files.map((file) => ({
      id: String(file.id ?? ""),
      name: String(file.name ?? ""),
      type: String(file.type ?? ""),
      size: finiteNumber(file.size),
      chunkCount: finiteNumber(file.chunkCount),
      createdAt: finiteNumber(file.createdAt),
      relativePath: String(file.relativePath ?? ""),
      directoryPath: String(file.directoryPath ?? ""),
    })),
    chunks: chunks.map((chunk) => ({
      id: String(chunk.id ?? ""),
      fileId: String(chunk.fileId ?? ""),
      fileName: String(chunk.fileName ?? ""),
      index: finiteNumber(chunk.index),
      text: String(chunk.text ?? ""),
      ...pageField(chunk),
      embedding: embeddingOf(chunk.embedding),
    })),
    marks: marks.map((mark) => ({
      chunkId: String(mark.chunkId ?? ""),
      fileId: String(mark.fileId ?? ""),
      fileName: String(mark.fileName ?? ""),
      index: finiteNumber(mark.index),
      text: String(mark.text ?? ""),
      ...pageField(mark),
      color: String(mark.color ?? ""),
      createdAt: finiteNumber(mark.createdAt),
    })),
  };
}

async function loadSnapshot(db) {
  if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SNAPSHOT_STORE, "readonly");
    const req = tx.objectStore(SNAPSHOT_STORE).get(SNAPSHOT_KEY);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function saveSnapshot(bytes) {
  const db = await openSnapshotDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore(SNAPSHOT_STORE).put(bytes, SNAPSHOT_KEY);
    });
  } finally {
    db.close();
  }
}

export async function bootEngine() {
  if (exportsRef) return;
  if (!window.odin) {
    throw new Error("Odin runtime did not load.");
  }
  const mem = new window.odin.WasmMemoryInterface();
  mem.setIntSize(4);
  const imports = window.odin.setupDefaultImports(mem, null);
  const response = await fetch(
    new URL("../wasm/quokkadoc.wasm", import.meta.url),
  );
  if (!response.ok) {
    throw new Error(`Could not load the library engine (${response.status}).`);
  }
  const wasm = await WebAssembly.instantiate(
    await response.arrayBuffer(),
    imports,
  );
  exportsRef = wasm.instance.exports;
  mem.setExports(exportsRef);
  if (exportsRef.memory) mem.setMemory(exportsRef.memory);
  if (exportsRef._start) exportsRef._start();
  ctx = exportsRef.default_context_ptr();

  const db = await openSnapshotDb();
  try {
    const saved = await loadSnapshot(db);
    if (saved instanceof Uint8Array && saved.byteLength > 0) {
      const ptr = call("qd_input", [saved.byteLength]);
      new Uint8Array(memory().buffer, ptr, saved.byteLength).set(saved);
      const rc = call("qd_restore", [ptr, saved.byteLength]);
      if (rc !== 0) {
        const err = readResult();
        throw new Error(err?.error || "Could not restore the library.");
      }
      return;
    }
    const legacy = await readLegacyLibrary(db);
    if (!legacy) return;
    const payload = new TextEncoder().encode(
      JSON.stringify({ op: "import", ...legacy }),
    );
    const ptr = call("qd_input", [payload.byteLength]);
    new Uint8Array(memory().buffer, ptr, payload.byteLength).set(payload);
    const rc = call("qd_exec", [ptr, payload.byteLength]);
    if (rc !== 0) {
      const err = readResult();
      throw new Error(err?.error || "Could not move the existing library.");
    }
  } finally {
    db.close();
  }
  await persist();
}

async function persist() {
  const ptr = call("qd_snapshot_ptr", []);
  const len = call("qd_snapshot_len", []);
  if (!ptr || !len) return;
  const bytes = new Uint8Array(memory().buffer, ptr, len).slice();
  await saveSnapshot(bytes);
}

/**
 * @param {Record<string, unknown>} request
 * @param {{ persist?: boolean }} [options]
 */
export async function engineExec(request, options = {}) {
  await bootEngine();
  const payload = new TextEncoder().encode(JSON.stringify(request));
  const ptr = call("qd_input", [payload.byteLength]);
  new Uint8Array(memory().buffer, ptr, payload.byteLength).set(payload);
  const rc = call("qd_exec", [ptr, payload.byteLength]);
  const data = readResult();
  if (rc !== 0) {
    throw new Error(
      data && typeof data.error === "string"
        ? data.error
        : "Library request failed.",
    );
  }
  if (options.persist) await persist();
  return data;
}
