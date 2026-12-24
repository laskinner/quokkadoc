/**
 * Extract plain text from uploaded files in the browser.
 */

import { chunkPages, chunkText } from "./chunk.js";

const MAMMOTH_URL = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/+esm";
const PDF_JS_URL =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDF_WORKER_URL =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

/** @type {typeof import("pdfjs-dist") | null} */
let pdfjs = null;

async function loadPdfJs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import(PDF_JS_URL);
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
  return pdfjs;
}

/**
 * @param {File} file
 * @returns {Promise<{ text: string, page?: number | null }[]>}
 */
async function extractPdfPages(file) {
  const lib = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await lib.getDocument({ data }).promise;
  /** @type {{ text: string, page: number }[]} */
  const pages = [];

  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (text) {
      pages.push({ text, page: i });
    }
  }

  return pages;
}

/**
 * @param {File} file
 * @returns {Promise<string>}
 */
async function extractPlainText(file) {
  return file.text();
}

async function extractDocx(file) {
  const mammoth = await import(MAMMOTH_URL);
  const result = await mammoth.extractRawText({
    arrayBuffer: await file.arrayBuffer(),
  });
  return result.value || "";
}

/**
 * @param {File} file
 * @returns {boolean}
 */
export function isSupportedFile(file) {
  const name = file.name.toLowerCase();
  return (
    name.endsWith(".pdf") ||
    name.endsWith(".docx") ||
    name.endsWith(".txt") ||
    name.endsWith(".md") ||
    name.endsWith(".markdown") ||
    file.type === "application/pdf" ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    file.type.startsWith("text/")
  );
}

/**
 * @param {File} file
 * @returns {Promise<{ text: string, embedText: string, page: number | null, index: number }[]>}
 */
export async function extractAndChunk(file) {
  const name = file.name.toLowerCase();
  const isPdf = name.endsWith(".pdf") || file.type === "application/pdf";

  if (name.endsWith(".docx")) {
    const text = await extractDocx(file);
    if (!text.trim()) throw new Error("No text found in this document.");
    return chunkText(text).map((piece, index) => ({
      text: piece.text,
      embedText: piece.embedText,
      page: null,
      index,
    }));
  }

  if (isPdf) {
    const pages = await extractPdfPages(file);
    if (!pages.length) {
      throw new Error(
        "No extractable text found in this PDF (it may be scanned/image-only).",
      );
    }
    return chunkPages(pages);
  }

  const text = await extractPlainText(file);
  if (!text.trim()) {
    throw new Error("File is empty.");
  }

  return chunkText(text).map((piece, index) => ({
    text: piece.text,
    embedText: piece.embedText,
    page: null,
    index,
  }));
}
