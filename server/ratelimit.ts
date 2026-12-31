import { HttpError } from './http.ts';

/** Counts attempts per key in a fixed window. Kept in memory: NotedEh runs as a single process. */
export class RateLimit {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private max: number;
  private windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  take(key: string): void {
    const now = Date.now();
    if (this.hits.size > 10_000) this.forget();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    if (entry.count >= this.max) {
      const minutes = Math.ceil((entry.resetAt - now) / 60_000);
      throw new HttpError(429, minutes === 1 ? 'Too many attempts. Try again in a minute.' : 'Too many attempts. Try again in {minutes} minutes.', { values: { minutes } });
    }
    entry.count++;
  }

  /** Drops what is over. */
  forget(): void {
    const now = Date.now();
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
  }

  clear(key: string): void {
    this.hits.delete(key);
  }
}
