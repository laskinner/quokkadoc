/**
 * IndexedDB persistence for QuokkaDoc.
 * Files + chunk embeddings stay on-device, no auth required.
 */

const DB_NAME = "quokkadoc";
const DB_VERSION = 1;
const FILES_STORE = "files";
const CHUNKS_STORE = "chunks";

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

/**
 * @returns {Promise<IDBDatabase>}
 */
export function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const files = db.createObjectStore(FILES_STORE, { keyPath: "id" });
        files.createIndex("createdAt", "createdAt", { unique: false });
      }

      if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
        const chunks = db.createObjectStore(CHUNKS_STORE, { keyPath: "id" });
        chunks.createIndex("fileId", "fileId", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });

  return dbPromise;
}

/**
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * @typedef {object} StoredFile
 * @property {string} id
 * @property {string} name
 * @property {string} type
 * @property {number} size
 * @property {number} chunkCount
 * @property {number} createdAt
 */

/**
 * @typedef {object} StoredChunk
 * @property {string} id
 * @property {string} fileId
 * @property {string} fileName
 * @property {number} index
 * @property {string} text
 * @property {number | null} page
 * @property {Float32Array | number[]} embedding
 */

/**
 * @param {StoredFile} file
 * @param {StoredChunk[]} chunks
 */
export async function saveFileWithChunks(file, chunks) {
  const db = await openDb();
  const tx = db.transaction([FILES_STORE, CHUNKS_STORE], "readwrite");
  const files = tx.objectStore(FILES_STORE);
  const chunkStore = tx.objectStore(CHUNKS_STORE);

  files.put(file);
  for (const chunk of chunks) {
    // Store embeddings as plain arrays for structured clone friendliness.
    chunkStore.put({
      ...chunk,
      embedding: Array.from(chunk.embedding),
    });
  }

  await txDone(tx);
}

/**
 * @returns {Promise<StoredFile[]>}
 */
export async function listFiles() {
  const db = await openDb();
  const tx = db.transaction(FILES_STORE, "readonly");
  const store = tx.objectStore(FILES_STORE);
  /** @type {StoredFile[]} */
  const files = await requestToPromise(store.getAll());
  await txDone(tx);
  return files.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * @returns {Promise<StoredChunk[]>}
 */
export async function listAllChunks() {
  const db = await openDb();
  const tx = db.transaction(CHUNKS_STORE, "readonly");
  const store = tx.objectStore(CHUNKS_STORE);
  /** @type {StoredChunk[]} */
  const chunks = await requestToPromise(store.getAll());
  await txDone(tx);
  return chunks;
}

/**
 * @param {string} fileId
 */
export async function deleteFile(fileId) {
  const db = await openDb();
  const tx = db.transaction([FILES_STORE, CHUNKS_STORE], "readwrite");
  const files = tx.objectStore(FILES_STORE);
  const chunks = tx.objectStore(CHUNKS_STORE);
  const index = chunks.index("fileId");

  files.delete(fileId);

  const matching = await requestToPromise(index.getAllKeys(IDBKeyRange.only(fileId)));
  for (const key of matching) {
    chunks.delete(key);
  }

  await txDone(tx);
}

export async function clearAll() {
  const db = await openDb();
  const tx = db.transaction([FILES_STORE, CHUNKS_STORE], "readwrite");
  tx.objectStore(FILES_STORE).clear();
  tx.objectStore(CHUNKS_STORE).clear();
  await txDone(tx);
}

/**
 * @returns {Promise<{ version: number, exportedAt: string, files: StoredFile[], chunks: StoredChunk[] }>}
 */
export async function exportLibrary() {
  const [files, chunks] = await Promise.all([listFiles(), listAllChunks()]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    files,
    chunks,
  };
}

/**
 * @param {{ files?: StoredFile[], chunks?: StoredChunk[] }} payload
 */
export async function importLibrary(payload) {
  if (!payload || !Array.isArray(payload.files) || !Array.isArray(payload.chunks)) {
    throw new Error("Invalid export file");
  }

  const db = await openDb();
  const tx = db.transaction([FILES_STORE, CHUNKS_STORE], "readwrite");
  const files = tx.objectStore(FILES_STORE);
  const chunks = tx.objectStore(CHUNKS_STORE);

  for (const file of payload.files) {
    files.put(file);
  }
  for (const chunk of payload.chunks) {
    chunks.put({
      ...chunk,
      embedding: Array.from(chunk.embedding ?? []),
    });
  }

  await txDone(tx);
}

/** Ask the browser to keep this origin's data when under storage pressure. */
export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return false;
  try {
    const already = await navigator.storage.persisted();
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
