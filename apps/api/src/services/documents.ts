import { randomUUID } from "node:crypto";
import type { DB } from "../db.js";

export interface DocumentRow {
  id: string;
  user_id: string;
  name: string;
  version: number;
  mime: string;
  size_bytes: number;
  status: "processing" | "ready" | "failed";
  error: string | null;
  page_count: number | null;
  chunk_count: number;
  extraction: string | null;
  created_at: string;
  updated_at: string;
}

export function normaliseName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function listDocuments(db: DB, userId: string): DocumentRow[] {
  return db
    .prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY updated_at DESC")
    .all(userId) as DocumentRow[];
}

export function getDocument(db: DB, userId: string, id: string): DocumentRow | undefined {
  // Always scoped by user: another user's id behaves exactly like a missing one.
  return db
    .prepare("SELECT * FROM documents WHERE id = ? AND user_id = ?")
    .get(id, userId) as DocumentRow | undefined;
}

/**
 * Create a document, or - if the user already has one with the same name -
 * start a new version of it. The old version's chunks are deleted in the same
 * transaction, so from this moment no answer can come from the old version.
 */
export function createOrReplace(
  db: DB,
  userId: string,
  file: { name: string; mime: string; size: number },
): { doc: DocumentRow; replaced: boolean } {
  return db.transaction(() => {
    const norm = normaliseName(file.name);
    const existing = db
      .prepare("SELECT * FROM documents WHERE user_id = ? AND normalized_name = ?")
      .get(userId, norm) as DocumentRow | undefined;

    if (existing) {
      db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?").run(existing.id, userId);
      db.prepare(
        `UPDATE documents SET name = ?, version = version + 1, mime = ?, size_bytes = ?,
           status = 'processing', error = NULL, page_count = NULL, chunk_count = 0,
           extraction = NULL, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      ).run(file.name, file.mime, file.size, existing.id, userId);
      return { doc: getDocument(db, userId, existing.id)!, replaced: true };
    }

    const id = randomUUID();
    db.prepare(
      `INSERT INTO documents (id, user_id, name, normalized_name, mime, size_bytes, status)
       VALUES (?, ?, ?, ?, ?, ?, 'processing')`,
    ).run(id, userId, file.name, norm, file.mime, file.size);
    return { doc: getDocument(db, userId, id)!, replaced: false };
  })();
}

/**
 * Delete a document and everything derived from it: its chunks (and their
 * keyword-index rows, via trigger), and the text + citations of every answer
 * that drew on it. Returns false if the user has no such document.
 */
export function deleteDocument(db: DB, userId: string, id: string): boolean {
  return db.transaction(() => {
    const doc = getDocument(db, userId, id);
    if (!doc) return false;
    db.prepare(
      `UPDATE messages SET content = '', citations = '[]', status = 'redacted'
       WHERE user_id = ? AND id IN (SELECT message_id FROM message_sources WHERE document_id = ?)`,
    ).run(userId, id);
    db.prepare("DELETE FROM message_sources WHERE document_id = ?").run(id);
    db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?").run(id, userId);
    db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(id, userId);
    return true;
  })();
}
