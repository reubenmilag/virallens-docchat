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
  chatModel: process.env.GEMINI_CHAT_MODEL ?? "gemini-2.5-flash",
  embedModel: process.env.GEMINI_EMBED_MODEL ?? "gemini-embedding-001",
  embedDims: num("EMBED_DIMS", 768),
  maxUploadBytes: num("MAX_UPLOAD_MB", 25) * 1024 * 1024,
  pdfPagesPerBatch: num("PDF_PAGES_PER_BATCH", 6),
  ingestConcurrency: num("INGEST_CONCURRENCY", 3),
  // Retrieval
  topKPerRetriever: num("TOP_K_PER_RETRIEVER", 24),
  contextChunks: num("CONTEXT_CHUNKS", 8),
  // Below this cosine similarity a vector hit is treated as noise.
  minVectorScore: num("MIN_VECTOR_SCORE", 0.45),
};

if (!config.jwtSecret) {
  throw new Error("JWT_SECRET must be set in production");
}
