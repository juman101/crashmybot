import { db } from "./db.ts";

const HOUR = 3_600_000;

/** Counts this attempt and says whether it is still within the limit. */
export function allow(key: string, limit: number, windowMs = HOUR): boolean {
  const now = Date.now();
  return db.transaction(() => {
    db.run("DELETE FROM rate_limits WHERE at < ?", now - 24 * HOUR);
    const used = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM rate_limits WHERE key = ? AND at > ?", key, now - windowMs)!.n;
    if (used >= limit) return false;
    db.run("INSERT INTO rate_limits (key, at) VALUES (?, ?)", key, now);
    return true;
  });
}
export const DAY = 24 * HOUR;

/** A message that is safe and useful to show to the person using the site. */
export class UserError extends Error {}
