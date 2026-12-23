import { db, type User } from "./db.ts";

export const PRICE = 49;
export const PRO = { phone: 4, typed: 4, bots: 15 };
export const FREE = { typed: 1, bots: 1 };
const MONTH = 30 * 24 * 3_600_000;

export const isPro = (user: User) =>
  (user.subscription_status === "active" || user.subscription_status === "trialing") && (user.period_end ?? 0) > Date.now();

export type Allowance = { plan: "free" | "pro"; phone: number; typed: number; bots: number; renewsAt: number | null };

/** What the person can still use. Failed tests are not counted. */
export function allowance(user: User): Allowance {
  const pro = isPro(user);
  const since = pro ? (user.period_start ?? Date.now() - MONTH) : 0;
  const used = (mode: "typed" | "phone") =>
    db.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM spent WHERE user_id = ? AND mode = ? AND plan = ? AND at >= ?",
      user.id,
      mode,
      pro ? "pro" : "free",
      since,
    )!.n;
  return pro
    ? {
        plan: "pro",
        phone: Math.max(0, PRO.phone - used("phone")),
        typed: Math.max(0, PRO.typed - used("typed")),
        bots: PRO.bots,
        renewsAt: user.period_end,
      }
    : { plan: "free", phone: 0, typed: Math.max(0, FREE.typed - used("typed")), bots: FREE.bots, renewsAt: null };
}
