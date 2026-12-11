import { randomUUID } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { clearSession, hashPassword, requireAuth, setSession, verifyPassword } from "../auth.js";
import type { DB } from "../db.js";

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(200),
});

export function authRouter(db: DB, opts: { rateLimit: boolean }): Router {
  const r = Router();
  const limiter = opts.rateLimit
    ? rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false })
    : (_req: unknown, _res: unknown, next: () => void) => next();

  r.post("/signup", limiter, async (req, res) => {
    const parsed = Credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    const { email, password } = parsed.data;
    const exists = db.prepare("SELECT 1 FROM users WHERE email = ?").get(email);
    if (exists) return res.status(409).json({ error: "An account with this email already exists." });
    const id = randomUUID();
    db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)").run(
      id,
      email,
      await hashPassword(password),
    );
    setSession(res, id);
    res.status(201).json({ user: { id, email } });
  });

  r.post("/login", limiter, async (req, res) => {
    const parsed = Credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid email or password." });
    const { email, password } = parsed.data;
    const user = db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(email) as
      | { id: string; email: string; password_hash: string }
      | undefined;
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    setSession(res, user.id);
    res.json({ user: { id: user.id, email: user.email } });
  });

  r.post("/logout", (_req, res) => {
    clearSession(res);
    res.json({ ok: true });
  });

  r.get("/me", requireAuth, (req, res) => {
    const user = db.prepare("SELECT id, email FROM users WHERE id = ?").get(req.userId) as
      | { id: string; email: string }
      | undefined;
    if (!user) {
      clearSession(res);
      return res.status(401).json({ error: "Please sign in." });
    }
    res.json({ user });
  });

  return r;
}
