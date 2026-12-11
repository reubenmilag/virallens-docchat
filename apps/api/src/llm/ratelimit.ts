/**
 * Sliding-window limiter: at most `perMinute` units in any 60s window.
 * Gemini counts each text in an embedding batch as one request, so callers
 * acquire one unit per text, not per HTTP call.
 */
export class RateLimiter {
  private stamps: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(private perMinute: number) {}

  acquire(units = 1): Promise<void> {
    const run = this.queue.then(() => this.take(Math.min(units, this.perMinute)));
    // Keep the chain alive even if a waiter is abandoned.
    this.queue = run.catch(() => {});
    return run;
  }

  private async take(units: number): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 60_000);
      if (this.stamps.length + units <= this.perMinute) {
        for (let i = 0; i < units; i++) this.stamps.push(now);
        return;
      }
      const waitFor = 60_000 - (now - this.stamps[this.stamps.length + units - this.perMinute - 1]) + 50;
      await new Promise((r) => setTimeout(r, Math.max(50, waitFor)));
    }
  }
}

/** Seconds Gemini asks us to wait in a 429 response ("retryDelay": "35s"), if any. */
export function retryDelaySeconds(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(msg);
  return m ? Number(m[1]) : null;
}

export function statusOf(err: unknown): number | undefined {
  const s = (err as { status?: number }).status;
  if (typeof s === "number") return s;
  const m = /"code"\s*:\s*(\d{3})/.exec(err instanceof Error ? err.message : "");
  return m ? Number(m[1]) : undefined;
}

/** A message safe and useful to show an end user (never raw provider JSON). */
export function friendlyLlmError(err: unknown): string {
  const status = statusOf(err);
  const msg = err instanceof Error ? err.message : "";
  if (status === 429) {
    return /per ?day|PerDay/i.test(msg)
      ? "The AI service's daily usage limit has been reached. Please try again tomorrow."
      : "The AI service is rate-limiting us right now. Please try again in a minute.";
  }
  if (status === 503 || status === 500) return "The AI service is busy right now. Please try again shortly.";
  if (status === 400 && /api key/i.test(msg)) return "The AI service rejected the API key. Check GEMINI_API_KEY.";
  return "The AI service failed while processing this file. Please try again.";
}
