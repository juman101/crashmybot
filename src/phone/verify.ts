import { db, type Bot, type User } from "../db.ts";
import { personaById } from "../engine/personas.ts";
import { newId } from "../ids.ts";
import { allow, DAY, UserError } from "../limits.ts";
import { VerifySession, type RelayMessage } from "./relay.ts";
import { placeVerifyCall } from "./twilio.ts";

const sessions = new Map<string, VerifySession>();
const TIMEOUT_MS = 150_000;

/** Calls the bot once to ask for its code. */
export async function startVerification(bot: Bot, user: User) {
  if (!bot.phone || !bot.phone_code || !bot.consent_at) throw new UserError("Save the bot's phone number first.");
  if (db.one("SELECT 1 FROM verifications WHERE bot_id = ? AND status = 'calling'", bot.id)) {
    throw new UserError("We are already calling this number.");
  }
  // These limits also protect someone whose number was typed in by mistake.
  if (!allow(`verify-number:${bot.phone}`, 3, DAY) || !allow(`verify-user:${user.id}`, 10, DAY)) {
    throw new UserError("We have called this number enough for today. Please try again tomorrow.");
  }
  const id = newId();
  db.run(
    "INSERT INTO verifications (id, bot_id, phone, code, status, created_at) VALUES (?, ?, ?, ?, 'calling', ?)",
    id,
    bot.id,
    bot.phone,
    bot.phone_code,
    Date.now(),
  );
  setTimeout(() => verificationEnded(id), TIMEOUT_MS).unref();
  try {
    const sid = await placeVerifyCall({ id, to: bot.phone, voice: personaById("prompt_thief").voice });
    db.run("UPDATE verifications SET call_sid = ? WHERE id = ?", sid, id);
  } catch (error) {
    verificationEnded(id);
    console.error("verification call failed:", error);
    throw new UserError("We couldn't call that number. Check it and try again.");
  }
}

/** Twilio opened the audio line for a check. Null if we are not expecting it. */
export function openVerifyLine(
  id: string,
  send: ConstructorParameters<typeof VerifySession>[1],
): { handle(message: RelayMessage): void } | null {
  const check = db.one<{ code: string }>("SELECT code FROM verifications WHERE id = ? AND status = 'calling'", id);
  if (!check || sessions.has(id)) return null;
  const session = new VerifySession(check.code, send);
  sessions.set(id, session);
  return session;
}

/** Safe to call more than once: only the first call settles the check. */
export function verificationEnded(id: string) {
  const session = sessions.get(id);
  session?.finish();
  sessions.delete(id);
  const passed = session?.passed ?? false;
  db.transaction(() => {
    const settled = db.run(
      "UPDATE verifications SET status = ?, heard = ? WHERE id = ? AND status = 'calling'",
      passed ? "passed" : "failed",
      session?.heard ?? "",
      id,
    );
    if (!settled || !passed) return;
    // Only if the owner has not switched to another number in the meantime.
    db.run(
      `UPDATE bots SET phone_verified_at = ? WHERE EXISTS (
         SELECT 1 FROM verifications v WHERE v.id = ? AND v.bot_id = bots.id AND v.phone = bots.phone AND v.code = bots.phone_code)`,
      Date.now(),
      id,
    );
  });
}

/** Checks that were under way when the server stopped. */
export function recoverVerifications() {
  db.run("UPDATE verifications SET status = 'failed' WHERE status = 'calling'");
}
