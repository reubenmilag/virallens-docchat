import { config } from "../config.js";
import type { DB } from "../db.js";
import { blobToEmbedding } from "../db.js";
import type { LlmProvider } from "../llm/types.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  documentName: string;
  docVersion: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  vectorScore: number | null;
  keywordRank: number | null;
  score: number;
}

interface ChunkRow {
  rowid: number;
  id: string;
  document_id: string;
  name: string;
  doc_version: number;
  page_start: number | null;
  page_end: number | null;
  heading: string | null;
  content: string;
}

const STOPWORDS = new Set(
  "a an and are as at be by can do does for from has have how i in is it its of on or our that the their them there these this to was we what when where which who why will with you your about into than then they".split(
    " ",
  ),
);

/**
 * Hybrid retrieval over ONE user's ready documents:
 *  - vector search (semantic match) and
 *  - FTS5 keyword search (exact numbers, codes, names - common in tables),
 * merged with reciprocal rank fusion.
 *
 * Every query carries `user_id = ?` and only reads chunks whose doc_version
 * equals the document's current version, so other users' data and replaced
 * versions can never be returned.
 */
export async function retrieve(
  db: DB,
  llm: LlmProvider,
  userId: string,
  query: string,
  documentIds?: string[],
): Promise<RetrievedChunk[]> {
  const scope = documentIds?.length
    ? ` AND c.document_id IN (${documentIds.map(() => "?").join(",")})`
    : "";
  const scopeArgs = documentIds?.length ? documentIds : [];

  const base = `FROM chunks c JOIN documents d ON d.id = c.document_id
    WHERE c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND c.doc_version = d.version${scope}`;

  // --- vector search (brute force: per-user corpora are small) ---
  const [qv] = await llm.embed([query], "query");
  const rows = db
    .prepare(`SELECT c.rowid, c.embedding ${base}`)
    .all(userId, userId, ...scopeArgs) as { rowid: number; embedding: Buffer }[];
  const vectorHits = rows
    .map((r) => ({ rowid: r.rowid, score: dot(qv, blobToEmbedding(r.embedding)) }))
    .filter((h) => h.score >= config.minVectorScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, config.topKPerRetriever);

  // --- keyword search ---
  const terms = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.\-/]*/gu) ?? []))]
    .map((t) => t.replace(/[.\-/]+$/, ""))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
  let keywordHits: { rowid: number }[] = [];
  if (terms.length) {
    const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
    keywordHits = db
      .prepare(
        `SELECT c.rowid ${base.replace("FROM chunks c", "FROM chunks_fts JOIN chunks c ON c.rowid = chunks_fts.rowid")}
         AND chunks_fts MATCH ? ORDER BY bm25(chunks_fts) LIMIT ?`,
      )
      .all(userId, userId, ...scopeArgs, match, config.topKPerRetriever) as { rowid: number }[];
  }

  // --- reciprocal rank fusion ---
  const K = 60;
  const fused = new Map<number, { score: number; vectorScore: number | null; keywordRank: number | null }>();
  vectorHits.forEach((h, i) => {
    fused.set(h.rowid, { score: 1 / (K + i + 1), vectorScore: h.score, keywordRank: null });
  });
  keywordHits.forEach((h, i) => {
    const e = fused.get(h.rowid) ?? { score: 0, vectorScore: null, keywordRank: null };
    e.score += 1 / (K + i + 1);
    e.keywordRank = i + 1;
    fused.set(h.rowid, e);
  });

  const top = [...fused.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, config.contextChunks);
  if (top.length === 0) return [];

  const details = db
    .prepare(
      `SELECT c.rowid, c.id, c.document_id, d.name, c.doc_version, c.page_start, c.page_end, c.heading, c.content
       ${base} AND c.rowid IN (${top.map(() => "?").join(",")})`,
    )
    .all(userId, userId, ...scopeArgs, ...top.map(([rowid]) => rowid)) as ChunkRow[];
  const byRowid = new Map(details.map((d) => [d.rowid, d]));

  return top
    .map(([rowid, s]) => {
      const d = byRowid.get(rowid);
      if (!d) return null;
      return {
        id: d.id,
        documentId: d.document_id,
        documentName: d.name,
        docVersion: d.doc_version,
        pageStart: d.page_start,
        pageEnd: d.page_end,
        heading: d.heading,
        content: d.content,
        vectorScore: s.vectorScore,
        keywordRank: s.keywordRank,
        score: s.score,
      } satisfies RetrievedChunk;
    })
    .filter((x): x is RetrievedChunk => x !== null);
}

function dot(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}
