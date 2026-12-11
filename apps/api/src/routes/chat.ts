import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { DB } from "../db.js";
import type { LlmProvider } from "../llm/types.js";
import { friendlyLlmError } from "../llm/ratelimit.js";
import { answerQuestion, type Citation } from "../services/answer.js";

interface MessageRow {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  citations: string;
  status: "ok" | "not_found" | "redacted" | "error";
  created_at: string;
}

const Ask = z.object({
  conversationId: z.string().uuid().optional(),
  question: z.string().trim().min(1, "Ask a question.").max(2000),
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

export function chatRouter(db: DB, llm: LlmProvider): Router {
  const r = Router();

  /** Current version of each of the user's documents, to flag stale citations. */
  const versions = (userId: string) =>
    new Map(
      (db.prepare("SELECT id, version FROM documents WHERE user_id = ?").all(userId) as {
        id: string;
        version: number;
      }[]).map((d) => [d.id, d.version]),
    );

  const toDto = (m: MessageRow, current: Map<string, number>) => {
    const parsed = JSON.parse(m.citations) as { citations?: Citation[]; related?: unknown[] } | Citation[];
    const citations = Array.isArray(parsed) ? parsed : (parsed.citations ?? []);
    const related = Array.isArray(parsed) ? [] : (parsed.related ?? []);
    return {
      id: m.id,
      role: m.role,
      status: m.status,
      content:
        m.status === "redacted"
          ? "This answer was removed because a document it used was deleted."
          : m.content,
      citations: citations.map((c) => ({
        ...c,
        // The document has since been replaced by a newer version.
        outdated: current.get(c.documentId) !== c.docVersion,
      })),
      related,
      createdAt: m.created_at,
    };
  };

  r.get("/conversations", (req, res) => {
    const rows = db
      .prepare("SELECT id, title, created_at FROM conversations WHERE user_id = ? ORDER BY created_at DESC")
      .all(req.userId);
    res.json({ conversations: rows });
  });

  r.get("/conversations/:id", (req, res) => {
    const conv = db
      .prepare("SELECT id, title, created_at FROM conversations WHERE id = ? AND user_id = ?")
      .get(req.params.id, req.userId);
    if (!conv) return res.status(404).json({ error: "Conversation not found." });
    const msgs = db
      .prepare("SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at, rowid")
      .all(req.params.id, req.userId) as MessageRow[];
    const current = versions(req.userId!);
    res.json({ conversation: conv, messages: msgs.map((m) => toDto(m, current)) });
  });

  r.delete("/conversations/:id", (req, res) => {
    const info = db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(req.params.id, req.userId);
    if (info.changes === 0) return res.status(404).json({ error: "Conversation not found." });
    res.json({ ok: true });
  });

  r.post("/chat", async (req, res) => {
    const parsed = Ask.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    const { question, documentIds } = parsed.data;
    const userId = req.userId!;

    let conversationId = parsed.data.conversationId;
    if (conversationId) {
      const own = db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, userId);
      if (!own) return res.status(404).json({ error: "Conversation not found." });
    } else {
      conversationId = randomUUID();
      db.prepare("INSERT INTO conversations (id, user_id, title) VALUES (?, ?, ?)").run(
        conversationId,
        userId,
        question.slice(0, 80),
      );
    }

    // Only answered turns are used as context for follow-up questions.
    const history = (
      db
        .prepare(
          `SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? AND status = 'ok'
           ORDER BY created_at, rowid`,
        )
        .all(conversationId, userId) as { role: "user" | "assistant"; content: string }[]
    ).slice(-6);

    const userMsgId = randomUUID();
    db.prepare(
      "INSERT INTO messages (id, conversation_id, user_id, role, content) VALUES (?, ?, ?, 'user', ?)",
    ).run(userMsgId, conversationId, userId, question);

    let result;
    try {
      result = await answerQuestion(db, llm, userId, question, history, documentIds);
    } catch (err) {
      console.error("answer failed", err);
      const id = randomUUID();
      db.prepare(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, status)
         VALUES (?, ?, ?, 'assistant', ?, 'error')`,
      ).run(id, conversationId, userId, "Something went wrong while answering. Please try again.");
      return res.status(502).json({ error: friendlyLlmError(err), conversationId });
    }

    const asstId = randomUUID();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, citations, status)
         VALUES (?, ?, ?, 'assistant', ?, ?, ?)`,
      ).run(
        asstId,
        conversationId,
        userId,
        result.text,
        JSON.stringify({ citations: result.citations, related: result.related }),
        result.status,
      );
      // Record every document this answer showed text from - including the
      // "related passages" of a refusal - so deleting one wipes the answer too.
      const docs = new Map<string, number>();
      for (const c of [...result.citations, ...result.related]) docs.set(c.documentId, c.docVersion);
      const ins = db.prepare("INSERT INTO message_sources (message_id, document_id, doc_version) VALUES (?, ?, ?)");
      for (const [docId, v] of docs) ins.run(asstId, docId, v);
    })();

    const current = versions(userId);
    const rows = db
      .prepare("SELECT * FROM messages WHERE id IN (?, ?) AND user_id = ? ORDER BY created_at, rowid")
      .all(userMsgId, asstId, userId) as MessageRow[];
    res.json({ conversationId, messages: rows.map((m) => toDto(m, current)) });
  });

  return r;
}
