/**
 * Odin library running as js_wasm32. SQLite lives inside the module.
 * The serialized database is kept in IndexedDB so a refresh restores it.
 */

const SNAPSHOT_DB = "quokkadoc";
const SNAPSHOT_STORE = "library";
const SNAPSHOT_KEY = "sqlite";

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

function openSnapshotDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SNAPSHOT_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSnapshot() {
  const db = await openSnapshotDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readonly");
      const req = tx.objectStore(SNAPSHOT_STORE).get(SNAPSHOT_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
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
  const response = await fetch(new URL("../wasm/quokkadoc.wasm", import.meta.url));
  if (!response.ok) {
    throw new Error(`Could not load the library engine (${response.status}).`);
  }
  const wasm = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  exportsRef = wasm.instance.exports;
  mem.setExports(exportsRef);
  if (exportsRef.memory) mem.setMemory(exportsRef.memory);
  if (exportsRef._start) exportsRef._start();
  ctx = exportsRef.default_context_ptr();

  const saved = await loadSnapshot();
  if (saved instanceof Uint8Array && saved.byteLength > 0) {
    const ptr = call("qd_input", [saved.byteLength]);
    new Uint8Array(memory().buffer, ptr, saved.byteLength).set(saved);
    const rc = call("qd_restore", [ptr, saved.byteLength]);
    if (rc !== 0) {
      const err = readResult();
      throw new Error(err?.error || "Could not restore the library.");
    }
  }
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
      data && typeof data.error === "string" ? data.error : "Library request failed.",
    );
  }
  if (options.persist) await persist();
  return data;
}
