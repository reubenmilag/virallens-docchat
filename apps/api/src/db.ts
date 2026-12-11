import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DB = Database.Database;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per logical document. Uploading a file with the same name again
-- bumps "version" and replaces every chunk of the previous version.
CREATE TABLE IF NOT EXISTS documents (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  mime            TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('processing','ready','failed')),
  error           TEXT,
  page_count      INTEGER,
  chunk_count     INTEGER NOT NULL DEFAULT 0,
  extraction      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, normalized_name)
);

-- user_id is denormalised onto chunks so every retrieval query can filter
-- on it directly - isolation does not depend on a join being written right.
CREATE TABLE IF NOT EXISTS chunks (
  rowid        INTEGER PRIMARY KEY,
  id           TEXT NOT NULL UNIQUE,
  document_id  TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_version  INTEGER NOT NULL,
  ordinal      INTEGER NOT NULL,
  page_start   INTEGER,
  page_end     INTEGER,
  heading      TEXT,
  content      TEXT NOT NULL,
  embedding    BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_user ON chunks(user_id);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(document_id);

-- Keyword index. rowid matches chunks.rowid; kept in sync by the triggers below.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  content, heading, tokenize = 'porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, content, heading) VALUES (new.rowid, new.content, coalesce(new.heading, ''));
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  DELETE FROM chunks_fts WHERE rowid = old.rowid;
END;

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS conversations_user ON conversations(user_id);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content         TEXT NOT NULL,
  -- JSON array of citations (assistant only)
  citations       TEXT NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','not_found','redacted','error')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id);

-- Which documents (and which version) an answer drew on. Used to wipe
-- answers when a document is deleted and to flag answers from old versions.
CREATE TABLE IF NOT EXISTS message_sources (
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  doc_version INTEGER NOT NULL,
  PRIMARY KEY (message_id, document_id)
);
CREATE INDEX IF NOT EXISTS message_sources_doc ON message_sources(document_id);
`;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // Overwrite freed pages so deleted document text does not linger in the file.
  db.pragma("secure_delete = ON");
  db.exec(SCHEMA);
  return db;
}

export function embeddingToBlob(v: number[] | Float32Array): Buffer {
  const f = v instanceof Float32Array ? v : Float32Array.from(v);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

export function blobToEmbedding(b: Buffer): Float32Array {
  // Copy so the Float32Array is aligned regardless of the Buffer's offset.
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}
