/**
 * Character-based chunking with clean display text + expanded embed windows.
 *
 * Small-to-big / sentence-window style:
 * - `text`      non-overlapping partition (what the user reads)
 * - `embedText` the same span plus ±context from the source (what we vectorize)
 *
 * Overlap is used only for retrieval quality. Neighbors in the UI are clean
 * chunks, so preceding/following context no longer repeats the same tails.
 */

/**
 * @typedef {object} TextChunk
 * @property {string} text clean, non-overlapping display text
 * @property {string} embedText text expanded with surrounding context for embedding
 * @property {number} start start offset in the normalized source
 * @property {number} end end offset in the normalized source (exclusive)
 */

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeText(text) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Prefer breaking near the end of a window on paragraph / sentence boundaries.
 * @param {string} source
 * @param {number} start
 * @param {number} end
 * @param {number} size
 * @returns {number}
 */
function preferBoundaryEnd(source, start, end, size) {
  if (end >= source.length) return end;

  const window = source.slice(start, end);
  const breakAt = Math.max(
    window.lastIndexOf("\n\n"),
    window.lastIndexOf(". "),
    window.lastIndexOf("? "),
    window.lastIndexOf("! "),
    window.lastIndexOf("\n"),
  );

  if (breakAt > size * 0.4) {
    return start + breakAt + 1;
  }
  return end;
}

/**
 * Partition text into non-overlapping clean chunks, each with an expanded
 * embed window built from surrounding characters of the source.
 *
 * @param {string} text
 * @param {{ size?: number, overlap?: number }} [options]
 *   size    target clean-chunk length (chars). Default 900.
 *   overlap how many chars of left/right context to fold into embedText.
 *           Default 150. (Not stored as separate display chunks.)
 * @returns {TextChunk[]}
 */
export function chunkText(text, options = {}) {
  const size = options.size ?? 900;
  const context = options.overlap ?? 150;

  const source = normalizeText(text);
  if (!source) return [];

  if (source.length <= size) {
    return [
      {
        text: source,
        embedText: source,
        start: 0,
        end: source.length,
      },
    ];
  }

  /** @type {TextChunk[]} */
  const chunks = [];
  let start = 0;

  while (start < source.length) {
    let end = preferBoundaryEnd(
      source,
      start,
      Math.min(start + size, source.length),
      size,
    );

    // Skip pure whitespace spans (shouldn't happen after normalize, but safe).
    const piece = source.slice(start, end).trim();
    if (!piece) {
      if (end >= source.length) break;
      start = end;
      continue;
    }

    // Align start/end to the trimmed piece so offsets match displayed text.
    const leading = source.slice(start, end).indexOf(piece);
    const cleanStart = start + Math.max(0, leading);
    const cleanEnd = cleanStart + piece.length;

    const embedStart = Math.max(0, cleanStart - context);
    const embedEnd = Math.min(source.length, cleanEnd + context);
    const embedText = source.slice(embedStart, embedEnd).trim();

    chunks.push({
      text: piece,
      embedText: embedText || piece,
      start: cleanStart,
      end: cleanEnd,
    });

    if (cleanEnd >= source.length) break;
    // Advance without overlap — neighbors supply reading context in the UI.
    start = cleanEnd;
  }

  return chunks;
}

/**
 * @param {{ text: string, page?: number | null }[]} pages
 * @param {{ size?: number, overlap?: number }} [options]
 * @returns {{ text: string, embedText: string, page: number | null, index: number }[]}
 */
export function chunkPages(pages, options = {}) {
  /** @type {{ text: string, embedText: string, page: number | null, index: number }[]} */
  const out = [];
  let index = 0;

  for (const page of pages) {
    const pieces = chunkText(page.text, options);
    for (const piece of pieces) {
      out.push({
        text: piece.text,
        embedText: piece.embedText,
        page: page.page ?? null,
        index: index++,
      });
    }
  }

  return out;
}
