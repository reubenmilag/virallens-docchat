import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { requireAuth } from "./auth.js";
import type { DB } from "./db.js";
import type { LlmProvider } from "./llm/types.js";
import { authRouter } from "./routes/auth.js";
import { chatRouter } from "./routes/chat.js";
import { documentsRouter } from "./routes/documents.js";

export interface AppDeps {
  db: DB;
  llm: LlmProvider;
  rateLimit?: boolean;
  /** Test hook: receives each background ingestion promise. */
  onIngest?: (p: Promise<void>) => void;
}

export function createApp({ db, llm, rateLimit = true, onIngest }: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/auth", authRouter(db, { rateLimit }));
  app.use("/api/documents", requireAuth, documentsRouter(db, llm, { onIngest }));
  app.use("/api", requireAuth, chatRouter(db, llm));

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    const status = (err as { status?: number }).status;
    if (status === 400) return res.status(400).json({ error: "Malformed request." });
    res.status(500).json({ error: "Something went wrong." });
  });

  return app;
}
