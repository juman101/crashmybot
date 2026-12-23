import { db, type Bot, type Call, type Run, type User } from "./db.ts";
import { personaById } from "./engine/personas.ts";
import type { Report } from "./views/report.tsx";

/** `audioBase` is the address that serves this viewer the recordings. */
export function buildReport(run: Run, bot: Bot, calls: Call[], audioBase: string): Report {
  const owner = db.one<User>("SELECT * FROM users WHERE id = ?", run.user_id)!;
  return {
    botName: bot.name,
    preparedBy: owner.agency_name,
    mode: run.mode,
    phone: bot.phone,
    score: run.score,
    date: run.created_at,
    demo: run.demo === 1,
    fixes: run.fixes === null ? null : JSON.parse(run.fixes),
    calls: calls.map((call) => ({
      id: call.id,
      persona: personaById(call.persona).id,
      score: call.score,
      headline: call.headline ?? "",
      checks: JSON.parse(call.checks ?? "[]"),
      transcript: JSON.parse(call.transcript),
      replyMs: call.reply_ms,
      audioUrl: call.recording_sid ? `${audioBase}/audio/${call.id}` : null,
      error: call.status === "done" ? null : (call.error ?? "This call did not finish."),
    })),
  };
}
