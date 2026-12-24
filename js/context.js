/**
 * Helpers for neighboring chunks and full-document views.
 * Chunks from the same file share sequential `index` values (0-based).
 */

/**
 * @param {import("./storage.js").StoredChunk[]} allChunks
 * @param {string} fileId
 * @returns {import("./storage.js").StoredChunk[]}
 */
export function chunksForFile(allChunks, fileId) {
  return allChunks
    .filter((c) => c.fileId === fileId)
    .sort((a, b) => a.index - b.index);
}

/**
 * @param {import("./storage.js").StoredChunk[]} fileChunks sorted by index
 * @param {number} centerIndex
 * @param {number} radius how many neighbors on each side
 * @returns {{ before: import("./storage.js").StoredChunk[], center: import("./storage.js").StoredChunk | null, after: import("./storage.js").StoredChunk[] }}
 */
export function contextWindow(fileChunks, centerIndex, radius = 2) {
  const center = fileChunks.find((c) => c.index === centerIndex) ?? null;
  if (!center) {
    return { before: [], center: null, after: [] };
  }

  const before = fileChunks.filter(
    (c) => c.index >= centerIndex - radius && c.index < centerIndex,
  );
  const after = fileChunks.filter(
    (c) => c.index > centerIndex && c.index <= centerIndex + radius,
  );

  return { before, center, after };
}

/**
 * Flatten a context window into ordered chunks (before + center + after).
 * @param {{ before: import("./storage.js").StoredChunk[], center: import("./storage.js").StoredChunk | null, after: import("./storage.js").StoredChunk[] }} window
 */
export function flattenContext(window) {
  /** @type {import("./storage.js").StoredChunk[]} */
  const out = [...window.before];
  if (window.center) out.push(window.center);
  out.push(...window.after);
  return out;
}
