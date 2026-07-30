/**
 * Thin bridge from the main thread to the embedding Web Worker.
 */

/**
 * Default: BGE-small — small/fast like MiniLM, stronger on technical English
 * (docs, science, code-ish passages). Re-embed library after model changes.
 */
export const DEFAULT_EMBED_MODEL = "Xenova/bge-small-en-v1.5";

/** Bump when the worker script changes so browsers fetch a fresh copy. */
const WORKER_VERSION = "20260730d";

export class EmbedClient {
  constructor(modelId = DEFAULT_EMBED_MODEL) {
    /** @type {Worker | null} */
    this.worker = null;
    /** @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
    this.pending = new Map();
    this.ready = false;
    /** @type {Promise<void> | null} */
    this._initPromise = null;
    this.modelId = modelId;
    /** Embedding width reported by the last embed call (bge-small = 384). */
    this.dims = 0;
  }

  /**
   * @param {(msg: { type: string, progress?: number, status?: string, message?: string }) => void} [onStatus]
   */
  async init(onStatus) {
    if (this.ready) return;
    if (this._initPromise) return this._initPromise;

    this._initPromise = this.#start(onStatus).catch((err) => {
      this._initPromise = null;
      this.ready = false;
      if (this.worker) {
        this.worker.terminate();
        this.worker = null;
      }
      throw err;
    });

    return this._initPromise;
  }

  /**
   * @param {(msg: { type: string, progress?: number, status?: string, message?: string }) => void} [onStatus]
   */
  async #start(onStatus) {
    const url = new URL("../workers/embed.worker.js", import.meta.url);
    url.searchParams.set("v", WORKER_VERSION);

    this.worker = new Worker(url, { type: "module" });

    this.worker.onmessage = (event) => {
      const data = event.data;

      if (data.type === "progress" || data.type === "status") {
        onStatus?.(data);
        return;
      }

      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);

      if (data.type === "error") {
        pending.reject(new Error(data.message || "Embedding worker error"));
        return;
      }

      pending.resolve(data);
    };

    this.worker.onerror = (err) => {
      const message = err.message || "Embedding worker failed";
      for (const [, pending] of this.pending) {
        pending.reject(new Error(message));
      }
      this.pending.clear();
    };

    await this.#call("init", { modelId: this.modelId });
    this.ready = true;
  }

  /**
   * @param {string} text
   * @param {{ isQuery?: boolean }} [options]
   *   isQuery — apply the model’s query prefix / instruction when needed.
   * @returns {Promise<Float32Array>}
   */
  async embed(text, options = {}) {
    await this.init();
    const result = await this.#call("embed", {
      text,
      isQuery: Boolean(options.isQuery),
    });
    if (typeof result.dims === "number") this.dims = result.dims;
    return new Float32Array(result.embedding);
  }

  /**
   * Embed document passages (no query instruction prefix).
   * @param {string[]} texts
   * @param {(done: number, total: number) => void} [onProgress]
   * @returns {Promise<Float32Array[]>}
   */
  async embedMany(texts, onProgress) {
    await this.init();
    /** @type {Float32Array[]} */
    const out = [];

    for (let i = 0; i < texts.length; i++) {
      const embedding = await this.embed(texts[i], { isQuery: false });
      out.push(embedding);
      onProgress?.(i + 1, texts.length);
    }

    return out;
  }

  /**
   * @param {string} type
   * @param {Record<string, unknown>} payload
   */
  #call(type, payload = {}) {
    if (!this.worker) {
      return Promise.reject(new Error("Worker not started"));
    }

    const id = crypto.randomUUID();

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload });
    });
  }
}
