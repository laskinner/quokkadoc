/**
 * Simple character-based chunking with overlap.
 * Good enough for approachable local RAG; swap later if needed.
 */

/**
 * @param {string} text
 * @param {{ size?: number, overlap?: number }} [options]
 * @returns {string[]}
 */
export function chunkText(text, options = {}) {
  const size = options.size ?? 900;
  const overlap = options.overlap ?? 150;

  const normalized = text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized) return [];
  if (normalized.length <= size) return [normalized];

  /** @type {string[]} */
  const chunks = [];
  let start = 0;

  while (start < normalized.length) {
    let end = Math.min(start + size, normalized.length);

    // Prefer breaking on a paragraph or sentence boundary near the end.
    if (end < normalized.length) {
      const window = normalized.slice(start, end);
      const breakAt = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf(". "),
        window.lastIndexOf("? "),
        window.lastIndexOf("! "),
        window.lastIndexOf("\n"),
      );

      if (breakAt > size * 0.4) {
        end = start + breakAt + 1;
      }
    }

    const piece = normalized.slice(start, end).trim();
    if (piece) chunks.push(piece);

    if (end >= normalized.length) break;
    start = Math.max(0, end - overlap);
  }

  return chunks;
}

/**
 * @param {{ text: string, page?: number | null }[]} pages
 * @param {{ size?: number, overlap?: number }} [options]
 * @returns {{ text: string, page: number | null, index: number }[]}
 */
export function chunkPages(pages, options = {}) {
  /** @type {{ text: string, page: number | null, index: number }[]} */
  const out = [];
  let index = 0;

  for (const page of pages) {
    const pieces = chunkText(page.text, options);
    for (const text of pieces) {
      out.push({
        text,
        page: page.page ?? null,
        index: index++,
      });
    }
  }

  return out;
}
