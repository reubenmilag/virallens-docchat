import { describe, expect, it } from "vitest";
import { friendlyLlmError, RateLimiter, retryDelaySeconds } from "../src/llm/ratelimit.js";

const quotaErr = Object.assign(
  new Error('{"error":{"code":429,"message":"Quota exceeded for metric: embed_content_free_tier_requests, limit: 100","details":[{"retryDelay":"35s"}]}}'),
  { status: 429 },
);

describe("rate limiting helpers", () => {
  it("reads Gemini's retryDelay hint", () => {
    expect(retryDelaySeconds(quotaErr)).toBe(35);
    expect(retryDelaySeconds(new Error("boom"))).toBeNull();
  });

  it("never exposes raw provider JSON to users", () => {
    const msg = friendlyLlmError(quotaErr);
    expect(msg).toMatch(/try again in a minute/);
    expect(msg).not.toContain("{");
  });

  it("lets a burst through up to the per-minute limit, then waits", async () => {
    const rl = new RateLimiter(5);
    const t0 = Date.now();
    await rl.acquire(5);
    expect(Date.now() - t0).toBeLessThan(50);
    const blocked = rl.acquire(1);
    const raced = await Promise.race([blocked.then(() => "acquired"), new Promise((r) => setTimeout(() => r("waiting"), 100))]);
    expect(raced).toBe("waiting");
  });
});
