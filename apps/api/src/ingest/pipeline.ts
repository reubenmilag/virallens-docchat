import { randomUUID } from "node:crypto";
import type { DB } from "../db.js";
import { embeddingToBlob } from "../db.js";
import type { LlmProvider } from "../llm/types.js";
import { friendlyLlmError, statusOf } from "../llm/ratelimit.js";
import { chunkPages, embeddingText } from "./chunk.js";
import { extract } from "./extract.js";

export interface IngestJob {
  documentId: string;
  userId: string;
  version: number;
  name: string;
  kind: "pdf" | "txt" | "md";
  bytes: Uint8Array;
}

/**
 * Extract -> chunk -> embed -> store. Runs after the upload request returns.
 * The original file is never written to disk; once this finishes only the
 * extracted chunks remain, which keeps "delete means gone" simple.
 */
export async function ingest(db: DB, llm: LlmProvider, job: IngestJob): Promise<void> {
  try {
    const extraction = await extract(job.bytes, job.kind, llm);
    const chunks = chunkPages(extraction.pages);
    if (chunks.length === 0) throw new Error("No text could be extracted from this file.");
    const vectors = await llm.embed(
      chunks.map((c) => embeddingText(job.name, c)),
      "document",
    );

    const commit = db.transaction(() => {
      // The user may have deleted the document, or uploaded a newer version,
      // while we were working. In either case this result must be discarded.
      const current = db
        .prepare("SELECT version FROM documents WHERE id = ? AND user_id = ?")
        .get(job.documentId, job.userId) as { version: number } | undefined;
      if (!current || current.version !== job.version) return false;

      const insert = db.prepare(
        `INSERT INTO chunks (id, document_id, user_id, doc_version, ordinal, page_start, page_end, heading, content, embedding)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      chunks.forEach((c, i) =>
        insert.run(
          randomUUID(),
          job.documentId,
          job.userId,
          job.version,
          i,
          c.pageStart,
          c.pageEnd,
          c.heading,
          c.content,
          embeddingToBlob(vectors[i]),
        ),
      );
      db.prepare(
        `UPDATE documents SET status = 'ready', error = NULL, page_count = ?, chunk_count = ?,
           extraction = ?, updated_at = datetime('now') WHERE id = ?`,
      ).run(extraction.pageCount, chunks.length, extraction.method, job.documentId);
      return true;
    });
    commit();
  } catch (err) {
    // Our own errors are already user-facing; provider errors are translated
    // (never show raw API JSON to the user).
    const own = err instanceof Error && statusOf(err) === undefined && !/^\s*\{/.test(err.message);
    const message = own ? (err as Error).message : friendlyLlmError(err);
    if (!own) console.warn("[ingest] failed:", err instanceof Error ? err.message.slice(0, 300) : err);
    db.prepare(
      `UPDATE documents SET status = 'failed', error = ?, updated_at = datetime('now')
       WHERE id = ? AND user_id = ? AND version = ?`,
    ).run(message.slice(0, 500), job.documentId, job.userId, job.version);
  } finally {
    // Drop our reference to the raw bytes as early as possible.
    job.bytes = new Uint8Array();
  }
}
