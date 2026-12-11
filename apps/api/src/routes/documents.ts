import { Router } from "express";
import multer from "multer";
import { config } from "../config.js";
import type { DB } from "../db.js";
import { detectKind } from "../ingest/extract.js";
import { ingest } from "../ingest/pipeline.js";
import type { LlmProvider } from "../llm/types.js";
import {
  createOrReplace,
  deleteDocument,
  getDocument,
  listDocuments,
  type DocumentRow,
} from "../services/documents.js";

export function toDto(d: DocumentRow) {
  return {
    id: d.id,
    name: d.name,
    version: d.version,
    sizeBytes: d.size_bytes,
    status: d.status,
    error: d.error,
    pageCount: d.page_count,
    chunkCount: d.chunk_count,
    extraction: d.extraction,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}

export function documentsRouter(
  db: DB,
  llm: LlmProvider,
  hooks: { onIngest?: (p: Promise<void>) => void } = {},
): Router {
  const r = Router();
  // Files stay in memory and are never written to disk.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });

  r.get("/", (req, res) => {
    res.json({ documents: listDocuments(db, req.userId!).map(toDto) });
  });

  r.get("/:id", (req, res) => {
    const doc = getDocument(db, req.userId!, req.params.id);
    if (!doc) return res.status(404).json({ error: "Document not found." });
    res.json({ document: toDto(doc) });
  });

  r.post("/", (req, res, next) => {
    upload.single("file")(req, res, (err: unknown) => {
      if (err) {
        const tooBig = (err as { code?: string }).code === "LIMIT_FILE_SIZE";
        return res.status(tooBig ? 413 : 400).json({
          error: tooBig ? `Files can be at most ${config.maxUploadBytes / 1024 / 1024} MB.` : "Upload failed.",
        });
      }
      next();
    });
  }, (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Choose a file to upload." });
    // multer decodes filenames as latin1; recover UTF-8 names.
    const name = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 255);
    const kind = detectKind(name, file.mimetype);
    if (!kind) return res.status(415).json({ error: "Only PDF, TXT and Markdown files are supported." });
    if (kind === "pdf" && file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return res.status(415).json({ error: "This file is not a valid PDF." });
    }

    const { doc, replaced } = createOrReplace(db, req.userId!, {
      name,
      mime: file.mimetype,
      size: file.size,
    });
    const job = ingest(db, llm, {
      documentId: doc.id,
      userId: req.userId!,
      version: doc.version,
      name: doc.name,
      kind,
      bytes: new Uint8Array(file.buffer),
    });
    hooks.onIngest?.(job);
    res.status(202).json({ document: toDto(doc), replaced });
  });

  r.delete("/:id", (req, res) => {
    const ok = deleteDocument(db, req.userId!, req.params.id);
    if (!ok) return res.status(404).json({ error: "Document not found." });
    res.json({ ok: true });
  });

  return r;
}
