/**
 * Library API. Documents and vectors live in the Odin SQLite engine.
 */

import { engineExec } from "./engine.js?v=20261225a";

/**
 * @typedef {object} StoredFile
 * @property {string} id
 * @property {string} name
 * @property {string} type
 * @property {number} size
 * @property {number} chunkCount
 * @property {number} createdAt
 * @property {string} [relativePath]
 * @property {string} [directoryPath]
 */

/**
 * @typedef {object} StoredChunk
 * @property {string} id
 * @property {string} fileId
 * @property {string} fileName
 * @property {number} index
 * @property {string} text
 * @property {number | null} page
 * @property {number[]} [embedding]
 */

/**
 * @typedef {"blue" | "green" | "yellow" | "orange"} MarkColor
 * @typedef {object} StoredMark
 * @property {string} chunkId
 * @property {string} fileId
 * @property {string} fileName
 * @property {number} index
 * @property {string} text
 * @property {number | null} page
 * @property {MarkColor} color
 * @property {number} createdAt
 */

/**
 * @typedef {object} SearchHit
 * @property {string} chunkId
 * @property {string} fileId
 * @property {string} fileName
 * @property {string} text
 * @property {number | null} page
 * @property {number} index
 * @property {number} score
 * @property {number} vectorScore
 * @property {number} keywordScore
 * @property {number} bm25Raw
 */

export async function getLibraryStatus() {
  return engineExec({ op: "status" });
}

/**
 * @param {{
 *  name: string,
 *  type: string,
 *  size: number,
 *  relativePath?: string,
 *  pieces: { text: string, embedText: string, page: number | null, index: number, embedding: number[] }[]
 * }} payload
 */
export async function indexFileWithChunks(payload) {
  return engineExec({ op: "index", ...payload }, { persist: true });
}

/** @returns {Promise<StoredFile[]>} */
export async function listFiles() {
  const data = await engineExec({ op: "files" });
  return Array.isArray(data?.files) ? data.files : [];
}

/** @returns {Promise<StoredChunk[]>} */
export async function listAllChunks() {
  const data = await engineExec({ op: "chunks" });
  return Array.isArray(data?.chunks) ? data.chunks : [];
}

/** @returns {Promise<StoredMark[]>} */
export async function listMarks() {
  const data = await engineExec({ op: "marks" });
  return Array.isArray(data?.marks) ? data.marks : [];
}

/** @param {StoredMark} mark */
export async function saveMark(mark) {
  await engineExec({ op: "mark", mark }, { persist: true });
}

/** @param {string} chunkId */
export async function deleteMark(chunkId) {
  await engineExec({ op: "unmark", chunkId }, { persist: true });
}

/** @param {string} fileId */
export async function deleteFile(fileId) {
  await engineExec({ op: "delete", fileId }, { persist: true });
}

export async function clearAll() {
  await engineExec({ op: "clear" }, { persist: true });
}

export async function exportLibrary() {
  return engineExec({ op: "export" });
}

/**
 * @param {{ files?: StoredFile[], chunks?: StoredChunk[], marks?: StoredMark[] }} payload
 */
export async function importLibrary(payload) {
  await engineExec({ op: "import", ...payload }, { persist: true });
}

/**
 * @param {string} query
 * @param {number[]} embedding
 * @param {{ topK?: number, minScore?: number, vectorWeight?: number, keywordWeight?: number }} [options]
 * @returns {Promise<SearchHit[]>}
 */
export async function searchChunks(query, embedding, options = {}) {
  const data = await engineExec({
    op: "search",
    query,
    embedding,
    ...options,
  });
  return Array.isArray(data?.hits) ? data.hits : [];
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return false;
  return navigator.storage.persist();
}
