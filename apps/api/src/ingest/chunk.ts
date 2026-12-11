import type { Page } from "./extract.js";

export interface Chunk {
  content: string;
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
}

interface Block {
  kind: "heading" | "table" | "text";
  text: string;
  page: number | null;
  level?: number;
}

const TARGET = 1600; // characters (~400 tokens) - small enough to cite precisely
const MAX = 2400;

/**
 * Structure-aware chunking:
 * - tracks the current heading path and stores it with each chunk;
 * - never splits a table between rows; a table bigger than MAX is split into
 *   row groups that each repeat the header row, so every piece is readable;
 * - records which page(s) each chunk came from, for citations.
 */
export function chunkPages(pages: Page[]): Chunk[] {
  const blocks = pages.flatMap((p) => toBlocks(p.markdown, p.page));
  const chunks: Chunk[] = [];
  const headings: string[] = [];
  let buf: Block[] = [];
  let bufLen = 0;

  const headingPath = () => (headings.filter(Boolean).join(" > ") || null);

  const flush = () => {
    const parts = buf.filter((b) => b.text.trim());
    if (parts.length) {
      const pagesIn = parts.map((b) => b.page).filter((p): p is number => p !== null);
      chunks.push({
        content: parts.map((b) => b.text).join("\n\n").trim(),
        heading: headingPath(),
        pageStart: pagesIn.length ? Math.min(...pagesIn) : null,
        pageEnd: pagesIn.length ? Math.max(...pagesIn) : null,
      });
    }
    buf = [];
    bufLen = 0;
  };

  for (const b of blocks) {
    if (b.kind === "heading") {
      flush();
      const level = b.level ?? 1;
      headings.length = level - 1;
      headings[level - 1] = b.text.replace(/^#+\s*/, "").trim();
      continue;
    }
    const pieces = b.kind === "table" ? splitTable(b) : splitText(b);
    for (const piece of pieces) {
      if (bufLen > 0 && bufLen + piece.text.length > TARGET) flush();
      buf.push(piece);
      bufLen += piece.text.length;
      if (piece.kind === "table" && bufLen > TARGET) flush();
    }
  }
  flush();
  return chunks;
}

function toBlocks(md: string, page: number | null): Block[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[] = [];

  const endPara = () => {
    if (para.join("").trim()) blocks.push({ kind: "text", text: para.join("\n").trim(), page });
    para = [];
  };
  const endTable = () => {
    if (table.length) blocks.push({ kind: "table", text: table.join("\n"), page });
    table = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\|.*\|$/.test(trimmed)) {
      endPara();
      table.push(trimmed);
      continue;
    }
    endTable();
    const h = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (h) {
      endPara();
      blocks.push({ kind: "heading", text: h[2], level: h[1].length, page });
    } else if (!trimmed) {
      endPara();
    } else {
      para.push(line);
    }
  }
  endPara();
  endTable();
  return blocks;
}

function splitTable(b: Block): Block[] {
  if (b.text.length <= MAX) return [b];
  const rows = b.text.split("\n");
  const hasHeader = rows.length > 1 && /^\|[\s:|-]+\|$/.test(rows[1]);
  const header = hasHeader ? rows.slice(0, 2) : [];
  const body = hasHeader ? rows.slice(2) : rows;
  const out: Block[] = [];
  let cur: string[] = [];
  let len = header.join("\n").length;
  for (const row of body) {
    if (cur.length && len + row.length > TARGET) {
      out.push({ ...b, text: [...header, ...cur].join("\n") });
      cur = [];
      len = header.join("\n").length;
    }
    cur.push(row);
    len += row.length + 1;
  }
  if (cur.length) out.push({ ...b, text: [...header, ...cur].join("\n") });
  return out;
}

function splitText(b: Block): Block[] {
  if (b.text.length <= MAX) return [b];
  // Split long paragraphs on sentence boundaries.
  const sentences = b.text.split(/(?<=[.!?])\s+/);
  const out: Block[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > TARGET) {
      out.push({ ...b, text: cur.trim() });
      cur = "";
    }
    // A single "sentence" longer than MAX (e.g. no punctuation) is hard-cut.
    if (s.length > MAX) {
      for (let i = 0; i < s.length; i += TARGET) out.push({ ...b, text: s.slice(i, i + TARGET) });
      continue;
    }
    cur += (cur ? " " : "") + s;
  }
  if (cur.trim()) out.push({ ...b, text: cur.trim() });
  return out;
}

/** Text that is embedded: document name and section give the vector context. */
export function embeddingText(docName: string, c: Chunk): string {
  return [`Document: ${docName}`, c.heading ? `Section: ${c.heading}` : "", c.content]
    .filter(Boolean)
    .join("\n");
}
