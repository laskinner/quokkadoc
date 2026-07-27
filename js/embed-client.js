/**
 * Thin bridge from the main thread to the embedding Web Worker.
 */

export class EmbedClient {
  constructor() {
    /** @type {Worker | null} */
    this.worker = null;
    /** @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
    this.pending = new Map();
    this.ready = false;
    this.modelId = "Xenova/all-MiniLM-L6-v2";
  }

  /**
   * @param {(msg: { type: string, progress?: number, status?: string, message?: string }) => void} [onStatus]
   */
  async init(onStatus) {
    if (this.ready) return;

    this.worker = new Worker(new URL("../workers/embed.worker.js", import.meta.url), {
      type: "module",
    });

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
   * @returns {Promise<Float32Array>}
   */
  async embed(text) {
    await this.init();
    const result = await this.#call("embed", { text });
    return new Float32Array(result.embedding);
  }

  /**
   * @param {string[]} texts
   * @param {(done: number, total: number) => void} [onProgress]
   * @returns {Promise<Float32Array[]>}
   */
  async embedMany(texts, onProgress) {
    await this.init();
    /** @type {Float32Array[]} */
    const out = [];

    for (let i = 0; i < texts.length; i++) {
      const embedding = await this.embed(texts[i]);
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
