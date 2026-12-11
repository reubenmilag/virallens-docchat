import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "./config.js";

export const SESSION_COOKIE = "session";
const MAX_AGE_S = 7 * 24 * 60 * 60;

declare module "express-serve-static-core" {
  interface Request {
    userId?: string;
  }
}

export function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 12);
}

export function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

export function setSession(res: Response, userId: string): void {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: MAX_AGE_S });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProduction,
    maxAge: MAX_AGE_S * 1000,
    path: "/",
  });
}

export function clearSession(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Reads the session cookie; responds 401 if missing or invalid. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string") {
    try {
      const payload = jwt.verify(token, config.jwtSecret) as { sub?: string };
      if (payload.sub) {
        req.userId = payload.sub;
        return next();
      }
    } catch {
      // fall through
    }
  }
  res.status(401).json({ error: "Please sign in." });
}
