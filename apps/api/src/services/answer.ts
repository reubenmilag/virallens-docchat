import type { DB } from "../db.js";
import type { LlmProvider } from "../llm/types.js";
import {
  ANSWER_SCHEMA,
  ANSWER_SYSTEM,
  escapeSourceText,
  REWRITE_SCHEMA,
  REWRITE_SYSTEM,
} from "./prompts.js";
import { retrieve, type RetrievedChunk } from "./retrieval.js";

export interface Citation {
  /** Marker number used in the answer text, e.g. 1 for [1]. */
  n: number;
  chunkId: string;
  documentId: string;
  documentName: string;
  docVersion: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  /** Verified verbatim quote from the chunk. */
  quote: string;
}

export interface AnswerResult {
  status: "ok" | "not_found";
  text: string;
  citations: Citation[];
  /** Passages shown when we decline to answer, so the user can read them. */
  related: Omit<Citation, "quote" | "n">[];
  standaloneQuestion: string;
}

interface ModelAnswer {
  found: boolean;
  answer: string;
  citations: { source: number; quote: string }[];
}

export const NOT_FOUND_TEXT =
  "I couldn't find an answer to that in your documents.";
const UNVERIFIED_TEXT =
  "I found passages that look related, but I couldn't verify an answer against them, so I'm not going to guess. You can check the passages below yourself.";

export async function answerQuestion(
  db: DB,
  llm: LlmProvider,
  userId: string,
  question: string,
  history: { role: "user" | "assistant"; content: string }[],
  documentIds?: string[],
): Promise<AnswerResult> {
  const standalone = await toStandalone(llm, question, history);
  const chunks = await retrieve(db, llm, userId, standalone, documentIds);

  if (chunks.length === 0) {
    // Nothing relevant: refuse without asking the model, so it cannot invent.
    return { status: "not_found", text: NOT_FOUND_TEXT, citations: [], related: [], standaloneQuestion: standalone };
  }

  const prompt = buildPrompt(standalone, chunks);
  const model = await llm.generateJson<ModelAnswer>({
    task: "answer",
    system: ANSWER_SYSTEM,
    prompt,
    schema: ANSWER_SCHEMA as unknown as Record<string, unknown>,
  });

  const related = chunks.slice(0, 3).map(toRef);
  if (!model.found) {
    const text = model.answer?.trim() ? stripMarkers(model.answer.trim()) : NOT_FOUND_TEXT;
    return { status: "not_found", text, citations: [], related, standaloneQuestion: standalone };
  }

  const verified = verifyCitations(model, chunks);
  if (verified.size === 0) {
    return { status: "not_found", text: UNVERIFIED_TEXT, citations: [], related, standaloneQuestion: standalone };
  }

  // Keep only markers whose citation survived verification, renumbered 1..n
  // in order of first appearance.
  const renumber = new Map<number, number>();
  const text = model.answer.replace(/\[(\d+)\]/g, (_m, d: string) => {
    const src = Number(d);
    if (!verified.has(src)) return "";
    if (!renumber.has(src)) renumber.set(src, renumber.size + 1);
    return `[${renumber.get(src)}]`;
  });
  // Sources cited only in the citations list (no marker) are appended.
  for (const src of verified.keys()) if (!renumber.has(src)) renumber.set(src, renumber.size + 1);

  const citations: Citation[] = [...renumber.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([src, n]) => ({ n, ...toRef(chunks[src - 1]), quote: verified.get(src)! }));

  return {
    status: "ok",
    text: tidy(text),
    citations,
    related: [],
    standaloneQuestion: standalone,
  };
}

function buildPrompt(question: string, chunks: RetrievedChunk[]): string {
  const sources = chunks
    .map((c, i) => {
      const pages =
        c.pageStart === null ? "" : c.pageStart === c.pageEnd ? ` page="${c.pageStart}"` : ` pages="${c.pageStart}-${c.pageEnd}"`;
      const section = c.heading ? `Section: ${escapeSourceText(c.heading)}\n` : "";
      return `<source id="${i + 1}" document="${escapeAttr(c.documentName)}"${pages}>\n${section}${escapeSourceText(c.content)}\n</source>`;
    })
    .join("\n\n");
  return `<sources>\n${sources}\n</sources>\n\n<question>\n${question}\n</question>`;
}

/**
 * A citation counts only if its quote really appears in the cited source.
 * This catches answers attributed to the wrong source and invented quotes.
 * Returns source-id -> quote for the citations that passed.
 */
export function verifyCitations(model: ModelAnswer, chunks: RetrievedChunk[]): Map<number, string> {
  const ok = new Map<number, string>();
  for (const c of model.citations ?? []) {
    const chunk = chunks[c.source - 1];
    if (!chunk || typeof c.quote !== "string") continue;
    const quote = c.quote.trim();
    if (normalise(quote).length < 8) continue;
    if (normalise(chunk.content).includes(normalise(quote)) && !ok.has(c.source)) {
      ok.set(c.source, quote);
    }
  }
  return ok;
}

function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[|*_`#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function toStandalone(
  llm: LlmProvider,
  question: string,
  history: { role: "user" | "assistant"; content: string }[],
): Promise<string> {
  if (history.length === 0) return question;
  const convo = history
    .slice(-6)
    .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 1500)}`)
    .join("\n");
  try {
    const r = await llm.generateJson<{ standalone_question: string }>({
      task: "rewrite",
      system: REWRITE_SYSTEM,
      prompt: `CONVERSATION:\n${convo}\n\nQUESTION:\n${question}`,
      schema: REWRITE_SCHEMA as unknown as Record<string, unknown>,
    });
    return r.standalone_question?.trim() || question;
  } catch {
    return question;
  }
}

function toRef(c: RetrievedChunk) {
  return {
    chunkId: c.id,
    documentId: c.documentId,
    documentName: c.documentName,
    docVersion: c.docVersion,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    heading: c.heading,
  };
}

function stripMarkers(s: string): string {
  return tidy(s.replace(/\[\d+\]/g, ""));
}

function tidy(s: string): string {
  return s.replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
}

function escapeAttr(s: string): string {
  return s.replace(/[<>"&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", '"': "&quot;", "&": "&amp;" })[ch]!);
}
