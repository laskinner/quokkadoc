/**
 * IndexedDB persistence for QuokkaDoc.
 * Files + chunk embeddings + page markers stay on-device, no auth required.
 */

const DB_NAME = "quokkadoc";
const DB_VERSION = 2;
const FILES_STORE = "files";
const CHUNKS_STORE = "chunks";
const MARKS_STORE = "marks";

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

/**
 * @returns {Promise<IDBDatabase>}
 */
export function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const oldVersion = event.oldVersion ?? 0;

      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const files = db.createObjectStore(FILES_STORE, { keyPath: "id" });
        files.createIndex("createdAt", "createdAt", { unique: false });
      }

      if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
        const chunks = db.createObjectStore(CHUNKS_STORE, { keyPath: "id" });
        chunks.createIndex("fileId", "fileId", { unique: false });
      }

      if (oldVersion < 2 && !db.objectStoreNames.contains(MARKS_STORE)) {
        const marks = db.createObjectStore(MARKS_STORE, { keyPath: "chunkId" });
        marks.createIndex("fileId", "fileId", { unique: false });
        marks.createIndex("color", "color", { unique: false });
        marks.createIndex("createdAt", "createdAt", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Failed to open IndexedDB"));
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
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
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
 * Post-it page marker on a chunk.
 * @typedef {"blue" | "green" | "yellow" | "orange"} MarkColor
 * @typedef {object} StoredMark
 * @property {string} chunkId
 * @property {string} fileId
 * @property {string} fileName
 * @property {number} index
 * @property {string} text snippet for the marked list
 * @property {number | null} page
 * @property {MarkColor} color
 * @property {number} createdAt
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
 * @returns {Promise<StoredMark[]>}
 */
export async function listMarks() {
  const db = await openDb();
  const tx = db.transaction(MARKS_STORE, "readonly");
  const store = tx.objectStore(MARKS_STORE);
  /** @type {StoredMark[]} */
  const marks = await requestToPromise(store.getAll());
  await txDone(tx);
  return marks.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Upsert a page marker on a chunk.
 * @param {StoredMark} mark
 */
export async function saveMark(mark) {
  const db = await openDb();
  const tx = db.transaction(MARKS_STORE, "readwrite");
  tx.objectStore(MARKS_STORE).put(mark);
  await txDone(tx);
}

/**
 * @param {string} chunkId
 */
export async function deleteMark(chunkId) {
  const db = await openDb();
  const tx = db.transaction(MARKS_STORE, "readwrite");
  tx.objectStore(MARKS_STORE).delete(chunkId);
  await txDone(tx);
}

/**
 * Remove all marks for a file (when the file is deleted).
 * @param {string} fileId
 */
export async function deleteMarksForFile(fileId) {
  const db = await openDb();
  const tx = db.transaction(MARKS_STORE, "readwrite");
  const store = tx.objectStore(MARKS_STORE);
  const index = store.index("fileId");
  const keys = await requestToPromise(
    index.getAllKeys(IDBKeyRange.only(fileId)),
  );
  for (const key of keys) {
    store.delete(key);
  }
  await txDone(tx);
}

/**
 * @param {string} fileId
 */
export async function deleteFile(fileId) {
  const db = await openDb();
  const tx = db.transaction(
    [FILES_STORE, CHUNKS_STORE, MARKS_STORE],
    "readwrite",
  );
  const files = tx.objectStore(FILES_STORE);
  const chunks = tx.objectStore(CHUNKS_STORE);
  const marks = tx.objectStore(MARKS_STORE);
  const chunkIndex = chunks.index("fileId");
  const markIndex = marks.index("fileId");

  files.delete(fileId);

  const chunkKeys = await requestToPromise(
    chunkIndex.getAllKeys(IDBKeyRange.only(fileId)),
  );
  for (const key of chunkKeys) {
    chunks.delete(key);
  }

  const markKeys = await requestToPromise(
    markIndex.getAllKeys(IDBKeyRange.only(fileId)),
  );
  for (const key of markKeys) {
    marks.delete(key);
  }

  await txDone(tx);
}

export async function clearAll() {
  const db = await openDb();
  const tx = db.transaction(
    [FILES_STORE, CHUNKS_STORE, MARKS_STORE],
    "readwrite",
  );
  tx.objectStore(FILES_STORE).clear();
  tx.objectStore(CHUNKS_STORE).clear();
  tx.objectStore(MARKS_STORE).clear();
  await txDone(tx);
}

/**
 * @returns {Promise<{ version: number, exportedAt: string, files: StoredFile[], chunks: StoredChunk[], marks: StoredMark[] }>}
 */
export async function exportLibrary() {
  const [files, chunks, marks] = await Promise.all([
    listFiles(),
    listAllChunks(),
    listMarks(),
  ]);
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    files,
    chunks,
    marks,
  };
}

/**
 * @param {{ files?: StoredFile[], chunks?: StoredChunk[], marks?: StoredMark[] }} payload
 */
export async function importLibrary(payload) {
  if (
    !payload ||
    !Array.isArray(payload.files) ||
    !Array.isArray(payload.chunks)
  ) {
    throw new Error("Invalid export file");
  }

  const db = await openDb();
  const tx = db.transaction(
    [FILES_STORE, CHUNKS_STORE, MARKS_STORE],
    "readwrite",
  );
  const files = tx.objectStore(FILES_STORE);
  const chunks = tx.objectStore(CHUNKS_STORE);
  const marks = tx.objectStore(MARKS_STORE);

  for (const file of payload.files) {
    files.put(file);
  }
  for (const chunk of payload.chunks) {
    chunks.put({
      ...chunk,
      embedding: Array.from(chunk.embedding ?? []),
    });
  }
  if (Array.isArray(payload.marks)) {
    for (const mark of payload.marks) {
      marks.put(mark);
    }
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
