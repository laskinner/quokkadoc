/**
 * Embedding worker — loads Transformers.js + MiniLM entirely in the browser.
 * First run downloads the model (~23MB); later runs use the browser cache.
 */

import {
  pipeline,
  env,
} from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";

// Browser-friendly defaults.
env.allowLocalModels = false;
env.useBrowserCache = true;

/** @type {Awaited<ReturnType<typeof pipeline>> | null} */
let extractor = null;
let modelId = "Xenova/all-MiniLM-L6-v2";

/**
 * @param {unknown} data
 */
function post(data) {
  self.postMessage(data);
}

/**
 * Mean-pool last hidden state if the pipeline returns token embeddings.
 * feature-extraction with pooling options usually returns a flat vector already.
 * @param {any} output
 * @returns {Float32Array}
 */
function toVector(output) {
  // transformers.js feature-extraction typically returns Tensor-like data.
  const data = output?.data ?? output;

  if (data instanceof Float32Array) {
    return data;
  }

  if (ArrayBuffer.isView(data)) {
    return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  }

  if (Array.isArray(data)) {
    // Nested token embeddings: average pool.
    if (Array.isArray(data[0])) {
      const dims = data[0].length;
      const acc = new Float32Array(dims);
      for (const row of data) {
        for (let i = 0; i < dims; i++) acc[i] += row[i];
      }
      for (let i = 0; i < dims; i++) acc[i] /= data.length;
      return acc;
    }
    return new Float32Array(data);
  }

  throw new Error("Unexpected embedding output shape");
}

/**
 * @param {string} text
 * @returns {Promise<Float32Array>}
 */
async function embedText(text) {
  if (!extractor) {
    throw new Error("Model not initialized");
  }

  const output = await extractor(text, {
    pooling: "mean",
    normalize: true,
  });

  return toVector(output);
}

self.onmessage = async (event) => {
  const { id, type } = event.data;

  try {
    if (type === "init") {
      modelId = event.data.modelId || modelId;
      post({ type: "status", status: "loading", message: `Loading ${modelId}…` });

      extractor = await pipeline("feature-extraction", modelId, {
        dtype: "q8",
        progress_callback: (progress) => {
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
        },
      });

      post({ id, type: "ready", modelId });
      post({ type: "status", status: "ready", message: `Ready (${modelId})` });
      return;
    }

    if (type === "embed") {
      const text = String(event.data.text ?? "").trim();
      if (!text) {
        throw new Error("Empty text");
      }

      const embedding = await embedText(text);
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
