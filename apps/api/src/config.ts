import path from "node:path";

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

const isTest = process.env.NODE_ENV === "test" || process.env.VITEST === "true";

export const config = {
  port: num("API_PORT", num("PORT", 4000)),
  dataDir: path.resolve(process.env.DATA_DIR ?? "./data"),
  jwtSecret:
    process.env.JWT_SECRET ||
    (isTest || process.env.NODE_ENV !== "production"
      ? "dev-only-insecure-secret-change-me"
      : ""),
  isProduction: process.env.NODE_ENV === "production",
  // "gemini" in normal use; "fake" gives deterministic offline behaviour for tests.
  llmProvider: (process.env.LLM_PROVIDER ?? (isTest ? "fake" : "gemini")) as
    | "gemini"
    | "fake",
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  // Tried in order for answers; the second is a backup when the first is busy.
  chatModels: (process.env.GEMINI_CHAT_MODELS ?? "gemini-3.5-flash-lite,gemini-3.1-flash-lite")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
  // Tried in order for PDF transcription. flash-lite reads tables well and has
  // far more free-tier headroom; flash is the fallback when lite is unavailable.
  transcribeModels: (process.env.GEMINI_TRANSCRIBE_MODELS ?? "gemini-3.5-flash-lite,gemini-3.5-flash")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
  embedModel: process.env.GEMINI_EMBED_MODEL ?? "gemini-embedding-001",
  embedDims: num("EMBED_DIMS", 768),
  maxUploadBytes: num("MAX_UPLOAD_MB", 25) * 1024 * 1024,
  pdfPagesPerBatch: num("PDF_PAGES_PER_BATCH", 3),
  ingestConcurrency: num("INGEST_CONCURRENCY", 2),
  // Defaults sit just under Gemini's free-tier per-minute quotas (100 embed
  // texts/min). Raise them on a paid tier.
  embedPerMinute: num("EMBED_PER_MINUTE", 90),
  generatePerMinute: num("GENERATE_PER_MINUTE", 30),
  // Retrieval
  topKPerRetriever: num("TOP_K_PER_RETRIEVER", 24),
  contextChunks: num("CONTEXT_CHUNKS", 8),
  // Below this cosine similarity a vector hit is treated as noise.
  minVectorScore: num("MIN_VECTOR_SCORE", 0.45),
};

if (!config.jwtSecret) {
  throw new Error("JWT_SECRET must be set in production");
}
