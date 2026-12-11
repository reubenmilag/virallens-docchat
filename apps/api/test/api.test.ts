import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { FakeProvider } from "../src/llm/fake.js";

let db: DB;
let app: ReturnType<typeof createApp>;
let jobs: Promise<void>[];

beforeEach(() => {
  db = openDb(":memory:");
  jobs = [];
  app = createApp({ db, llm: new FakeProvider(), rateLimit: false, onIngest: (p) => jobs.push(p) });
});

async function user(email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
  return agent;
}

async function upload(agent: request.Agent, name: string, text: string) {
  const res = await agent.post("/api/documents").attach("file", Buffer.from(text), name).expect(202);
  await Promise.all(jobs);
  return res.body.document as { id: string; version: number };
}

async function ask(agent: request.Agent, question: string, extra: Record<string, unknown> = {}) {
  const res = await agent.post("/api/chat").send({ question, ...extra }).expect(200);
  return res.body.messages[1] as {
    id: string;
    status: string;
    content: string;
    citations: { documentId: string; quote: string; outdated: boolean }[];
  };
}

const POLICY_V1 = `# Refund policy
Customers can request a full refund within 30 days of purchase.
Refunds are paid back to the original payment method.`;

const POLICY_V2 = `# Refund policy
Customers can request a full refund within 14 days of purchase.
Refunds are paid back to the original payment method.`;

describe("auth", () => {
  it("rejects unauthenticated access", async () => {
    await request(app).get("/api/documents").expect(401);
    await request(app).post("/api/chat").send({ question: "hi" }).expect(401);
  });

  it("signs up, reads the session, logs in again", async () => {
    const a = await user("a@example.com");
    const me = await a.get("/api/auth/me").expect(200);
    expect(me.body.user.email).toBe("a@example.com");
    await request(app)
      .post("/api/auth/login")
      .send({ email: "a@example.com", password: "wrong password!" })
      .expect(401);
    await request(app)
      .post("/api/auth/login")
      .send({ email: "A@Example.com", password: "correct horse battery" })
      .expect(200);
  });

  it("refuses duplicate emails and short passwords", async () => {
    await user("a@example.com");
    await request(app).post("/api/auth/signup").send({ email: "a@example.com", password: "another pass" }).expect(409);
    await request(app).post("/api/auth/signup").send({ email: "b@example.com", password: "short" }).expect(400);
  });
});

describe("answers", () => {
  it("answers from an uploaded document with a verified citation", async () => {
    const a = await user("a@example.com");
    const doc = await upload(a, "policy.txt", POLICY_V1);
    const m = await ask(a, "How many days do customers have to request a refund?");
    expect(m.status).toBe("ok");
    expect(m.content).toContain("30 days");
    expect(m.citations).toHaveLength(1);
    expect(m.citations[0].documentId).toBe(doc.id);
    expect(POLICY_V1).toContain(m.citations[0].quote);
  });

  it("declines when the documents do not contain the answer", async () => {
    const a = await user("a@example.com");
    await upload(a, "policy.txt", POLICY_V1);
    const m = await ask(a, "What is the capital of Mongolia?");
    expect(m.status).toBe("not_found");
    expect(m.citations).toHaveLength(0);
  });

  it("declines when the user has no documents", async () => {
    const a = await user("a@example.com");
    const m = await ask(a, "How many days do customers have to request a refund?");
    expect(m.status).toBe("not_found");
  });
});

describe("privacy", () => {
  it("never lets one user see or use another user's document", async () => {
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    const doc = await upload(a, "policy.txt", POLICY_V1);

    expect((await b.get("/api/documents").expect(200)).body.documents).toHaveLength(0);
    await b.get(`/api/documents/${doc.id}`).expect(404);
    await b.delete(`/api/documents/${doc.id}`).expect(404);

    const question = "How many days do customers have to request a refund?";
    expect((await ask(b, question)).status).toBe("not_found");
    // Even naming A's document id explicitly must not reach it.
    const scoped = await ask(b, question, { documentIds: [doc.id] });
    expect(scoped.status).toBe("not_found");
    expect(JSON.stringify(scoped)).not.toContain("30 days");

    // A's document is untouched by B's attempts.
    expect((await ask(a, question)).status).toBe("ok");
  });

  it("keeps conversations private", async () => {
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    await upload(a, "policy.txt", POLICY_V1);
    const res = await a.post("/api/chat").send({ question: "refund days?" }).expect(200);
    await b.get(`/api/conversations/${res.body.conversationId}`).expect(404);
    await b.post("/api/chat").send({ question: "and?", conversationId: res.body.conversationId }).expect(404);
  });
});

describe("versions", () => {
  it("answers only from the newest version after a re-upload", async () => {
    const a = await user("a@example.com");
    const v1 = await upload(a, "policy.txt", POLICY_V1);
    const before = await ask(a, "How many days do customers have to request a refund?");
    expect(before.content).toContain("30 days");

    const v2 = await upload(a, "Policy.txt", POLICY_V2);
    expect(v2.id).toBe(v1.id);
    expect(v2.version).toBe(2);

    const after = await ask(a, "How many days do customers have to request a refund?");
    expect(after.content).toContain("14 days");
    expect(after.content).not.toContain("30 days");

    // Old chunks are physically gone.
    const old = db.prepare("SELECT count(*) AS n FROM chunks WHERE doc_version = 1").get() as { n: number };
    expect(old.n).toBe(0);

    // The earlier answer is flagged as coming from an outdated version.
    const convs = (await a.get("/api/conversations")).body.conversations as { id: string }[];
    const all = await Promise.all(convs.map((c) => a.get(`/api/conversations/${c.id}`)));
    const oldAnswer = all
      .flatMap((r) => r.body.messages)
      .find((m: { id: string }) => m.id === before.id);
    expect(oldAnswer.citations[0].outdated).toBe(true);
  });
});

describe("deletion", () => {
  it("removes the document, its index entries and answers derived from it", async () => {
    const a = await user("a@example.com");
    const doc = await upload(a, "policy.txt", POLICY_V1);
    const res = await a.post("/api/chat").send({ question: "How many days to request a refund?" }).expect(200);
    expect(res.body.messages[1].status).toBe("ok");

    await a.delete(`/api/documents/${doc.id}`).expect(200);

    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    expect(count("SELECT count(*) AS n FROM chunks")).toBe(0);
    expect(count("SELECT count(*) AS n FROM chunks_fts")).toBe(0);
    expect(count("SELECT count(*) AS n FROM documents")).toBe(0);
    expect(count("SELECT count(*) AS n FROM messages WHERE content LIKE '%30 days%'")).toBe(0);

    const conv = await a.get(`/api/conversations/${res.body.conversationId}`).expect(200);
    const answer = conv.body.messages[1];
    expect(answer.status).toBe("redacted");
    expect(answer.citations).toHaveLength(0);
    expect(JSON.stringify(conv.body)).not.toContain("30 days");

    expect((await ask(a, "How many days to request a refund?")).status).toBe("not_found");
  });
});

describe("uploads", () => {
  it("rejects unsupported and fake files", async () => {
    const a = await user("a@example.com");
    await a.post("/api/documents").attach("file", Buffer.from("x"), "photo.png").expect(415);
    await a.post("/api/documents").attach("file", Buffer.from("not a pdf"), "fake.pdf").expect(415);
  });

  it("marks empty files as failed", async () => {
    const a = await user("a@example.com");
    await upload(a, "empty.txt", "   \n  ");
    const docs = (await a.get("/api/documents")).body.documents;
    expect(docs[0].status).toBe("failed");
  });
});
