import { PDFDocument } from "pdf-lib";
import { extractText, getDocumentProxy } from "unpdf";
import { config } from "../config.js";
import type { LlmProvider } from "../llm/types.js";

export interface Page {
  /** 1-based page number, or null for formats without pages (txt/md). */
  page: number | null;
  markdown: string;
}

export interface Extraction {
  pages: Page[];
  pageCount: number | null;
  /** How the text was obtained - shown to the user so they can judge quality. */
  method: "ai-transcription" | "text-layer" | "mixed" | "plain-text";
}

export const SUPPORTED_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/x-markdown": "md",
};

export function detectKind(filename: string, mime: string): "pdf" | "txt" | "md" | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (ext === "md" || ext === "markdown") return "md";
  if (ext === "txt") return "txt";
  return null;
}

export async function extract(
  bytes: Uint8Array,
  kind: "pdf" | "txt" | "md",
  llm: LlmProvider,
): Promise<Extraction> {
  if (kind !== "pdf") {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (!text.trim()) throw new Error("The file is empty.");
    return { pages: [{ page: null, markdown: text }], pageCount: null, method: "plain-text" };
  }
  return extractPdf(bytes, llm);
}

async function extractPdf(bytes: Uint8Array, llm: LlmProvider): Promise<Extraction> {
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(bytes, { ignoreEncryption: false });
  } catch {
    throw new Error("Could not open this PDF. It may be corrupted or password-protected.");
  }
  const pageCount = src.getPageCount();
  if (pageCount === 0) throw new Error("The PDF has no pages.");

  // Text layer for every page: the fallback when AI transcription fails, and
  // a sanity check that the transcription did not drop a page.
  const textLayer = await readTextLayer(bytes);

  const batches: { first: number; count: number }[] = [];
  for (let first = 1; first <= pageCount; first += config.pdfPagesPerBatch) {
    batches.push({ first, count: Math.min(config.pdfPagesPerBatch, pageCount - first + 1) });
  }

  const results = await mapLimit(batches, config.ingestConcurrency, async (b) => {
    try {
      const slice = await PDFDocument.create();
      const idx = Array.from({ length: b.count }, (_, i) => b.first - 1 + i);
      const copied = await slice.copyPages(src, idx);
      copied.forEach((p) => slice.addPage(p));
      const md = await llm.transcribePdf(await slice.save(), b.first, b.count);
      const pages = splitPages(md, b.first, b.count);
      if (pages) return { pages, ai: true };
      console.warn(`[ingest] pages ${b.first}-${b.first + b.count - 1}: transcription missed page markers, using text layer`);
    } catch (err) {
      // Never fail silently: a misconfigured model once hid behind this fallback.
      console.warn(
        `[ingest] pages ${b.first}-${b.first + b.count - 1}: transcription failed, using text layer:`,
        err instanceof Error ? err.message.slice(0, 300) : err,
      );
    }
    const pages: Page[] = [];
    for (let p = b.first; p < b.first + b.count; p++) {
      pages.push({ page: p, markdown: textLayer[p - 1] ?? "" });
    }
    return { pages, ai: false };
  });

  const pages = results.flatMap((r) => r.pages).filter((p) => p.markdown.trim());
  if (pages.length === 0) {
    throw new Error(
      "No readable text found. If this is a scanned PDF, AI transcription failed - try again later.",
    );
  }
  const aiCount = results.filter((r) => r.ai).length;
  const method =
    aiCount === results.length ? "ai-transcription" : aiCount === 0 ? "text-layer" : "mixed";
  return { pages, pageCount, method };
}

async function readTextLayer(bytes: Uint8Array): Promise<string[]> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: false });
    return Array.isArray(text) ? text : [text];
  } catch {
    return [];
  }
}

/**
 * Split a transcription on <<<PAGE n>>> markers. Returns null if the model
 * did not mark every page we sent, so the caller falls back to the text layer
 * rather than attributing content to the wrong page.
 */
export function splitPages(md: string, first: number, count: number): Page[] | null {
  const re = /^\s*<<<PAGE\s+(\d+)\s*>>>\s*$/gm;
  const marks = [...md.matchAll(re)];
  if (marks.length === 0) return null;
  const pages: Page[] = [];
  const seen = new Set<number>();
  marks.forEach((m, i) => {
    const n = Number(m[1]);
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < marks.length ? (marks[i + 1].index ?? md.length) : md.length;
    if (n >= first && n < first + count && !seen.has(n)) {
      seen.add(n);
      pages.push({ page: n, markdown: stripFences(md.slice(start, end)).trim() });
    }
  });
  return seen.size === count ? pages : null;
}

function stripFences(s: string): string {
  return s.replace(/^```(?:markdown|md)?\s*$/gm, "");
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
