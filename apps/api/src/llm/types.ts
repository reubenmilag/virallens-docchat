export type EmbedKind = "document" | "query";

export interface LlmProvider {
  readonly name: string;
  /** One embedding per input, L2-normalised. */
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]>;
  /**
   * Transcribe a PDF (a small slice of a larger file) to Markdown, keeping
   * tables as Markdown tables. Must emit a `<<<PAGE n>>>` line before each
   * page, numbered from `firstPage`.
   */
  transcribePdf(pdf: Uint8Array, firstPage: number, pageCount: number): Promise<string>;
  /** Structured generation. `task` lets the offline fake pick a behaviour. */
  generateJson<T>(req: {
    task: "answer" | "rewrite";
    system: string;
    prompt: string;
    schema: Record<string, unknown>;
  }): Promise<T>;
}
