/**
 * Hybrid search: cosine vector similarity + BM25 keyword scores.
 *
 * Default blend: 0.5 * vector + 0.5 * normalized BM25.
 * Exact token hits surface even when pure semantics would bury them.
 */

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {number}
 */
export function cosineSimilarity(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;

  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }

  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Lightweight tokenizer: lowercase, unicode letters/digits, drop short tokens.
 * Good enough for client-side BM25 without a stemmer dependency.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  if (!text) return [];
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return raw.filter((t) => t.length >= 2);
}

/**
 * @typedef {object} Bm25Index
 * @property {number} n number of documents
 * @property {number} avgdl average document length (tokens)
 * @property {Map<string, number>} df document frequency per term
 * @property {Map<string, Map<string, number>>} tf term → docId → count
 * @property {Map<string, number>} docLen docId → token count
 * @property {number} k1
 * @property {number} b
 */

/**
 * Build a BM25 index over chunks. Keys are chunk ids.
 * @param {{ id: string, text: string }[]} docs
 * @param {{ k1?: number, b?: number }} [options]
 * @returns {Bm25Index}
 */
export function buildBm25Index(docs, options = {}) {
  const k1 = options.k1 ?? 1.2;
  const b = options.b ?? 0.75;

  /** @type {Map<string, number>} */
  const df = new Map();
  /** @type {Map<string, Map<string, number>>} */
  const tf = new Map();
  /** @type {Map<string, number>} */
  const docLen = new Map();

  let totalLen = 0;

  for (const doc of docs) {
    const tokens = tokenize(doc.text);
    docLen.set(doc.id, tokens.length);
    totalLen += tokens.length;

    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const t of tokens) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }

    for (const [term, count] of counts) {
      df.set(term, (df.get(term) ?? 0) + 1);
      let postings = tf.get(term);
      if (!postings) {
        postings = new Map();
        tf.set(term, postings);
      }
      postings.set(doc.id, count);
    }
  }

  const n = docs.length;
  return {
    n,
    avgdl: n > 0 ? totalLen / n : 0,
    df,
    tf,
    docLen,
    k1,
    b,
  };
}

/**
 * BM25 score for one document against a tokenized query.
 * @param {Bm25Index} index
 * @param {string} docId
 * @param {string[]} queryTokens
 * @returns {number}
 */
export function bm25Score(index, docId, queryTokens) {
  if (!queryTokens.length || index.n === 0) return 0;

  const dl = index.docLen.get(docId) ?? 0;
  if (dl === 0) return 0;

  const { k1, b, n, avgdl, df, tf } = index;
  let score = 0;

  // Unique query terms (BM25 typically sums over query terms once each)
  const unique = new Set(queryTokens);

  for (const term of unique) {
    const docFreq = df.get(term);
    if (!docFreq) continue;

    const freq = tf.get(term)?.get(docId) ?? 0;
    if (freq === 0) continue;

    // IDF as in Okapi BM25 (Robertson et al.)
    const idf = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
    const denom = freq + k1 * (1 - b + b * (dl / (avgdl || 1)));
    score += idf * ((freq * (k1 + 1)) / denom);
  }

  return score;
}

/**
 * Score every document in the index for a query string.
 * @param {Bm25Index} index
 * @param {string} query
 * @returns {Map<string, number>} docId → raw BM25
 */
export function bm25Scores(index, query) {
  const tokens = tokenize(query);
  /** @type {Map<string, number>} */
  const out = new Map();
  if (!tokens.length) return out;

  // Only docs that contain at least one query term
  /** @type {Set<string>} */
  const candidates = new Set();
  for (const term of new Set(tokens)) {
    const postings = index.tf.get(term);
    if (!postings) continue;
    for (const docId of postings.keys()) candidates.add(docId);
  }

  for (const docId of candidates) {
    out.set(docId, bm25Score(index, docId, tokens));
  }

  return out;
}

/**
 * Normalize scores to [0, 1] by dividing by the max (not min-max).
 * Keeps weaker keyword hits above zero so they still boost hybrid rank.
 * @param {Map<string, number>} scores
 * @returns {Map<string, number>}
 */
export function normalizeScores(scores) {
  /** @type {Map<string, number>} */
  const out = new Map();
  if (scores.size === 0) return out;

  let max = 0;
  for (const v of scores.values()) {
    if (v > max) max = v;
  }

  if (max <= 1e-12) {
    for (const id of scores.keys()) out.set(id, 0);
    return out;
  }

  for (const [id, v] of scores) {
    out.set(id, v / max);
  }
  return out;
}

/**
 * @typedef {object} SearchHit
 * @property {string} chunkId
 * @property {string} fileId
 * @property {string} fileName
 * @property {string} text
 * @property {number | null} page
 * @property {number} index
 * @property {number} score fused hybrid score
 * @property {number} vectorScore cosine similarity
 * @property {number} keywordScore normalized BM25 in [0, 1]
 * @property {number} bm25Raw unnormalized BM25
 */

/**
 * Pure vector search (kept for callers that want it).
 * @param {ArrayLike<number>} queryEmbedding
 * @param {{ id: string, fileId: string, fileName: string, text: string, page: number | null, index: number, embedding: ArrayLike<number> }[]} chunks
 * @param {{ topK?: number, minScore?: number }} [options]
 * @returns {SearchHit[]}
 */
export function searchChunks(queryEmbedding, chunks, options = {}) {
  return hybridSearch(queryEmbedding, "", chunks, {
    ...options,
    vectorWeight: 1,
    keywordWeight: 0,
  });
}

/**
 * Hybrid BM25 + vector search.
 *
 * @param {ArrayLike<number>} queryEmbedding
 * @param {string} queryText original query (for BM25)
 * @param {{ id: string, fileId: string, fileName: string, text: string, page: number | null, index: number, embedding: ArrayLike<number> }[]} chunks
 * @param {{
 *   topK?: number,
 *   minScore?: number,
 *   vectorWeight?: number,
 *   keywordWeight?: number,
 *   minVectorScore?: number,
 * }} [options]
 * @returns {SearchHit[]}
 */
export function hybridSearch(queryEmbedding, queryText, chunks, options = {}) {
  const topK = options.topK ?? 8;
  const minScore = options.minScore ?? 0.12;
  const vectorWeight = options.vectorWeight ?? 0.5;
  const keywordWeight = options.keywordWeight ?? 0.5;
  // Soft floor: pure keyword hits with weak semantics can still enter ranking
  const minVectorScore = options.minVectorScore ?? 0.05;

  const weightSum = vectorWeight + keywordWeight;
  const vw = weightSum > 0 ? vectorWeight / weightSum : 0.5;
  const kw = weightSum > 0 ? keywordWeight / weightSum : 0.5;

  const index = buildBm25Index(chunks);
  const rawBm25 = bm25Scores(index, queryText);
  const normBm25 = normalizeScores(rawBm25);

  /** @type {SearchHit[]} */
  const scored = [];

  for (const chunk of chunks) {
    if (!chunk.embedding || chunk.embedding.length === 0) continue;

    const vectorScore = cosineSimilarity(queryEmbedding, chunk.embedding);
    const bm25Raw = rawBm25.get(chunk.id) ?? 0;
    const keywordScore = normBm25.get(chunk.id) ?? 0;
    const score = vw * vectorScore + kw * keywordScore;

    // Keep if hybrid is good enough, or if there's a real keyword match,
    // or if semantics alone clear a low bar (semantic-only queries).
    const hasKeyword = bm25Raw > 0;
    if (score < minScore && !hasKeyword && vectorScore < minVectorScore) {
      continue;
    }
    // Drop pure noise: neither keywords nor meaningful vector signal
    if (!hasKeyword && vectorScore < minScore && score < minScore) {
      continue;
    }

    scored.push({
      chunkId: chunk.id,
      fileId: chunk.fileId,
      fileName: chunk.fileName,
      text: chunk.text,
      page: chunk.page ?? null,
      index: chunk.index,
      score,
      vectorScore,
      keywordScore,
      bm25Raw,
    });
  }

  // Prefer hybrid score; break ties with keyword then vector
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.keywordScore !== a.keywordScore)
      return b.keywordScore - a.keywordScore;
    return b.vectorScore - a.vectorScore;
  });

  return scored.slice(0, topK);
}
