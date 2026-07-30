/**
 * Embedding worker — Transformers.js in the browser.
 *
 * Default: BAAI bge-small-en-v1.5 (~33M params, 384-d).
 * Fast enough for interactive uploads; stronger than MiniLM on technical
 * English (docs, science, code-ish text) without Qwen-0.6B cost.
 */

import {
  pipeline,
  env,
} from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js";

env.allowLocalModels = false;
env.useBrowserCache = true;

/**
 * Model profiles — swap DEFAULT_MODEL_ID or pass modelId from the main thread.
 * @typedef {"mean" | "cls" | "none"} PoolingMode
 * @typedef {{
 *   pooling: PoolingMode,
 *   queryPrefix: string | null,
 *   preferWebGpu: boolean,
 *   dtype: string,
 * }} ModelProfile
 */

/** @type {Record<string, ModelProfile>} */
const PROFILES = {
  // Strong small default: technical English + general retrieval.
  "Xenova/bge-small-en-v1.5": {
    pooling: "mean",
    queryPrefix: "Represent this sentence for searching relevant passages: ",
    preferWebGpu: false,
    dtype: "q8",
  },
  // Original QuokkaDoc model — tiny fallback.
  "Xenova/all-MiniLM-L6-v2": {
    pooling: "mean",
    queryPrefix: null,
    preferWebGpu: false,
    dtype: "q8",
  },
  // Kept for optional experiments (slow on CPU/WASM).
  "onnx-community/Qwen3-Embedding-0.6B-ONNX": {
    pooling: "none", // last-token done manually
    queryPrefix: null, // uses Instruct/Query wrapper instead
    preferWebGpu: true,
    dtype: "q4",
  },
};

const DEFAULT_MODEL_ID = "Xenova/bge-small-en-v1.5";

/** Qwen3 query wrapper (only used for that profile). */
const QWEN_QUERY_TASK =
  "Given a document search query, retrieve relevant passages that answer the query";

/** @type {Awaited<ReturnType<typeof pipeline>> | null} */
let extractor = null;
let modelId = DEFAULT_MODEL_ID;
/** @type {ModelProfile} */
let profile = PROFILES[DEFAULT_MODEL_ID];

function post(data) {
  self.postMessage(data);
}

/**
 * @param {string} id
 * @returns {ModelProfile}
 */
function profileFor(id) {
  if (PROFILES[id]) return PROFILES[id];
  // Sensible default for unknown small models.
  return {
    pooling: "mean",
    queryPrefix: null,
    preferWebGpu: false,
    dtype: "q8",
  };
}

/**
 * @param {string} text
 * @param {{ isQuery?: boolean }} options
 */
function prepareText(text, options = {}) {
  const isQuery = Boolean(options.isQuery);

  if (/qwen/i.test(modelId) && isQuery) {
    return `Instruct: ${QWEN_QUERY_TASK}\nQuery:${text}`;
  }

  if (isQuery && profile.queryPrefix) {
    return profile.queryPrefix + text;
  }

  return text;
}

/**
 * @param {Float32Array} v
 * @returns {Float32Array}
 */
function l2Normalize(v) {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const norm = Math.sqrt(sum);
  if (norm < 1e-12) return v;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm;
  return out;
}

/**
 * @param {any} output
 * @returns {{ data: Float32Array, dims: number[] }}
 */
function tensorInfo(output) {
  if (output && output.data != null && output.dims) {
    const raw = output.data;
    const data =
      raw instanceof Float32Array
        ? raw
        : ArrayBuffer.isView(raw)
          ? new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)
          : new Float32Array(raw);
    return { data, dims: Array.from(output.dims) };
  }

  const raw = output?.data ?? output;
  if (raw instanceof Float32Array) return { data: raw, dims: [raw.length] };
  if (ArrayBuffer.isView(raw)) {
    const data = new Float32Array(
      raw.buffer,
      raw.byteOffset,
      raw.byteLength / 4,
    );
    return { data, dims: [data.length] };
  }
  if (Array.isArray(raw)) {
    if (Array.isArray(raw[0])) {
      const rows = raw.length;
      const cols = raw[0].length;
      const data = new Float32Array(rows * cols);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) data[r * cols + c] = raw[r][c];
      }
      return { data, dims: [rows, cols] };
    }
    return { data: new Float32Array(raw), dims: [raw.length] };
  }
  throw new Error("Unexpected embedding output shape");
}

/**
 * Last sequence position (Qwen3-style) from a full token matrix.
 * @param {any} output
 */
function lastTokenPool(output) {
  const { data, dims } = tensorInfo(output);

  if (dims.length === 1) return data.slice();
  if (dims.length === 2) {
    const [seq, hidden] = dims;
    return data.slice((seq - 1) * hidden, seq * hidden);
  }
  if (dims.length === 3) {
    const [, seq, hidden] = dims;
    return data.slice((seq - 1) * hidden, seq * hidden);
  }
  throw new Error(`Cannot last-token-pool dims=[${dims.join(",")}]`);
}

/**
 * Flatten pipeline output to a single normalized vector when needed.
 * @param {any} output
 * @param {PoolingMode} pooling
 */
function toEmbedding(output, pooling) {
  if (pooling === "none" && /qwen/i.test(modelId)) {
    return l2Normalize(lastTokenPool(output));
  }

  const { data, dims } = tensorInfo(output);
  if (dims.length === 1) return data;
  // Already pooled but still 2D [1, H]
  if (dims.length === 2 && dims[0] === 1) {
    return data.slice(0, dims[1]);
  }
  return l2Normalize(data);
}

/**
 * @param {string} text
 * @param {{ isQuery?: boolean }} [options]
 */
async function embedText(text, options = {}) {
  if (!extractor) throw new Error("Model not initialized");

  const prepared = prepareText(text, options);
  const pooling = profile.pooling;

  const output = await extractor(prepared, {
    pooling: pooling === "none" ? "none" : pooling,
    normalize: pooling !== "none",
  });

  return toEmbedding(output, pooling);
}

/**
 * @param {string} id
 * @param {(progress: any) => void} onProgress
 */
async function loadPipeline(id, onProgress) {
  const p = profileFor(id);
  const base = { progress_callback: onProgress };

  if (p.preferWebGpu) {
    try {
      return await pipeline("feature-extraction", id, {
        ...base,
        dtype: p.dtype,
        device: "webgpu",
      });
    } catch (err) {
      post({
        type: "status",
        status: "loading",
        message: `WebGPU unavailable; using WASM (${err instanceof Error ? err.message : String(err)})`,
      });
    }
  }

  try {
    return await pipeline("feature-extraction", id, {
      ...base,
      dtype: p.dtype,
    });
  } catch {
    return await pipeline("feature-extraction", id, {
      ...base,
      dtype: "q8",
    });
  }
}

self.onmessage = async (event) => {
  const { id, type } = event.data;

  try {
    if (type === "init") {
      modelId = event.data.modelId || modelId;
      profile = profileFor(modelId);

      post({
        type: "status",
        status: "loading",
        message: `Loading ${modelId}…`,
      });

      extractor = await loadPipeline(modelId, (progress) => {
        if (!progress) return;
        const ratio =
          typeof progress.progress === "number"
            ? progress.progress / 100
            : progress.loaded && progress.total
              ? progress.loaded / progress.total
              : undefined;

        post({
          type: "progress",
          status: progress.status,
          message: progress.file || progress.status || "Downloading model…",
          progress: ratio,
        });
      });

      post({
        id,
        type: "ready",
        modelId,
        pooling: profile.pooling,
      });
      post({ type: "status", status: "ready", message: `Ready (${modelId})` });
      return;
    }

    if (type === "embed") {
      const text = String(event.data.text ?? "").trim();
      if (!text) throw new Error("Empty text");

      const embedding = await embedText(text, {
        isQuery: Boolean(event.data.isQuery),
      });
      post({
        id,
        type: "embedding",
        embedding: Array.from(embedding),
        dims: embedding.length,
      });
      return;
    }

    throw new Error(`Unknown worker message type: ${type}`);
  } catch (err) {
    post({
      id,
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
