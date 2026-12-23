import { db } from "./db.ts";
import { DAY } from "./limits.ts";
import { deleteRecording } from "./phone/twilio.ts";

export const KEEP_RECORDINGS_DAYS = 90;

/** Deletes recordings at Twilio, then forgets them here. */
export async function deleteRecordings(where: "run_id" | "bot_id" | "user_id" | "older_than", value: string | number) {
  const condition = where === "older_than" ? "runs.created_at < ?" : where === "run_id" ? "runs.id = ?" : `runs.${where} = ?`;
  const calls = db.all<{ id: string; recording_sid: string }>(
    `SELECT calls.id, calls.recording_sid FROM calls JOIN runs ON runs.id = calls.run_id
     WHERE calls.recording_sid IS NOT NULL AND ${condition}`,
    value,
  );
  for (const call of calls) {
    await deleteRecording(call.recording_sid);
    db.run("UPDATE calls SET recording_sid = NULL WHERE id = ?", call.id);
  }
}

export function startCleanup() {
  const sweep = () =>
    deleteRecordings("older_than", Date.now() - KEEP_RECORDINGS_DAYS * DAY).catch((error) =>
      console.error("deleting old recordings failed:", error),
    );
  const forget = () => {
    db.run("DELETE FROM rate_limits WHERE at < ?", Date.now() - DAY);
    db.run("DELETE FROM login_tokens WHERE expires_at < ?", Date.now());
  };
  void sweep();
  setInterval(forget, DAY / 24).unref();
  setInterval(sweep, DAY).unref();
}
