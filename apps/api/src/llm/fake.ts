import type { EmbedKind, LlmProvider } from "./types.js";

/**
 * Deterministic, offline stand-in for Gemini, used by the test suite.
 * Embeddings are hashed bags of words, and "answers" quote the best sentence
 * from the sources - enough to exercise the real retrieval, isolation,
 * versioning, deletion and citation-verification code paths without a network.
 */
const DIMS = 256;

export class FakeProvider implements LlmProvider {
  readonly name = "fake";

  async embed(texts: string[], _kind: EmbedKind): Promise<Float32Array[]> {
    return texts.map((t) => {
      const v = new Float32Array(DIMS);
      for (const w of words(t)) v[hash(w) % DIMS] += 1;
      let s = 0;
      for (const x of v) s += x * x;
      const n = Math.sqrt(s) || 1;
      return v.map((x) => x / n);
    });
  }

  async transcribePdf(): Promise<string> {
    throw new Error("Fake provider cannot read PDFs; falls back to text extraction");
  }

  async generateJson<T>(req: { task: string; prompt: string }): Promise<T> {
    if (req.task === "rewrite") {
      const q = /QUESTION:\n([\s\S]*)$/.exec(req.prompt)?.[1]?.trim() ?? "";
      return { standalone_question: q } as T;
    }
    // Answer: find the sentence sharing the most words with the question.
    const question = /<question>\n([\s\S]*?)\n<\/question>/.exec(req.prompt)?.[1] ?? "";
    const qWords = new Set(words(question).filter((w) => w.length > 3));
    const sourceRe = /<source id="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g;
    let best: { id: number; sentence: string; score: number } | null = null;
    for (const m of req.prompt.matchAll(sourceRe)) {
      for (const sentence of m[2].split(/(?<=[.!?])\s+|\n+/)) {
        const score = words(sentence).filter((w) => qWords.has(w)).length;
        if (score > 0 && (!best || score > best.score)) {
          best = { id: Number(m[1]), sentence: sentence.trim(), score };
        }
      }
    }
    if (!best || best.score < 2) {
      return { found: false, answer: "", citations: [] } as T;
    }
    return {
      found: true,
      answer: `${best.sentence} [${best.id}]`,
      citations: [{ source: best.id, quote: best.sentence }],
    } as T;
  }
}

function words(t: string): string[] {
  return t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
