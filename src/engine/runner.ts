import Anthropic from "@anthropic-ai/sdk";
import { config, phoneReady } from "../config.ts";
import { db, type Bot, type Call, type Run, type User } from "../db.ts";
import { sendReportReady } from "../email.ts";
import { newId } from "../ids.ts";
import { allow, DAY, UserError } from "../limits.ts";
import { allowance, isPro } from "../plan.ts";
import { hangUp, placeTestCall } from "../phone/twilio.ts";
import { CallerSession, type RelayMessage } from "../phone/relay.ts";
import { BrainError, type Brain, type Meter } from "./brain.ts";
import { ClaudeBrain } from "./claude.ts";
import { DemoBrain } from "./demo.ts";
import { checksFor, FREE_PERSONAS, PERSONAS, personaById } from "./personas.ts";
import { scoreCall, scoreRun, settleChecks, type CheckResult, type Line } from "./score.ts";
import { typedCall, type FinishedCall } from "./typed.ts";

export const VERIFIED_FOR = 90 * DAY;
const MAX_ATTEMPTS = 2;
const AT_ONCE = { typed: 4, phone: 3 };
/** Twilio stops a call at 4 minutes, plus ringing. */
const PHONE_CALL_LIMIT_MS = 300_000;

/** A result that trying again will not change. The message is shown to the customer. */
class CallFailed extends Error {}

/** The line was not picked up. Worth one more try, and worth explaining. */
class CallMissed extends Error {}
const MISSED: Record<string, string> = {
  busy: "The line was busy both times we called.",
  "no-answer": "Nobody picked up either time we called.",
};

let brain: Brain | undefined;
const theBrain = () => (brain ??= config.demo ? new DemoBrain() : new ClaudeBrain());
export function useBrain(other: Brain) {
  brain = other;
}

export const phoneVerified = (bot: Bot) =>
  Boolean(bot.phone && bot.consent_at && bot.phone_verified_at && bot.phone_verified_at > Date.now() - VERIFIED_FOR);

/** Checks the plan and queues the calls. Returns the id of the new test. */
export function startRun(user: User, bot: Bot, mode: "typed" | "phone"): string {
  if (mode === "typed" && !bot.prompt) throw new UserError("Add your bot's instructions first, so we can act it out.");
  if (mode === "phone") {
    if (!isPro(user)) throw new UserError("Phone tests are part of the paid plan.");
    if (!phoneReady()) throw new UserError("Phone tests are not switched on for this site yet.");
    if (!phoneVerified(bot)) throw new UserError("Confirm the phone number before we call it.");
  }
  const { plan, typed } = allowance(user);
  if (plan === "free" && mode === "typed" && typed > 0 && !allow("free-tests", config.freeTestsPerDay, DAY)) {
    throw new UserError("Today's free tests are all taken. Please come back tomorrow.");
  }
  const runId = db.transaction(() => {
    const left = allowance(user);
    if (left[mode] < 1) {
      throw new UserError(
        left.plan === "free"
          ? "You have used your free test. The paid plan has more."
          : `You have used this month's ${mode} tests.`,
      );
    }
    if (db.one("SELECT 1 FROM runs WHERE bot_id = ? AND status = 'running'", bot.id)) {
      throw new UserError("A test of this bot is already running.");
    }
    const id = newId();
    db.run(
      "INSERT INTO runs (id, bot_id, user_id, mode, plan, status, demo, created_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)",
      id,
      bot.id,
      user.id,
      mode,
      left.plan,
      config.demo ? 1 : 0,
      Date.now(),
    );
    db.run(
      "INSERT INTO spent (run_id, user_id, mode, plan, at) VALUES (?, ?, ?, ?, ?)",
      id,
      user.id,
      mode,
      left.plan,
      Date.now(),
    );
    const personas = left.plan === "free" ? FREE_PERSONAS : PERSONAS.map((persona) => persona.id);
    personas.forEach((persona, position) =>
      db.run(
        "INSERT INTO calls (id, run_id, position, persona, status) VALUES (?, ?, ?, ?, 'queued')",
        newId(),
        id,
        position,
        persona,
      ),
    );
    return id;
  });
  wake();
  return runId;
}

type Job = Call & { mode: "typed" | "phone"; bot_id: string };
const active = new Map<string, Job>();
const finishing = new Set<string>();

function nextJob(): Job | undefined {
  const busy = [...active.values()];
  for (const mode of ["phone", "typed"] as const) {
    if (busy.filter((job) => job.mode === mode).length >= AT_ONCE[mode]) continue;
    const queued = db.all<Job>(
      `SELECT calls.*, runs.mode, runs.bot_id FROM calls JOIN runs ON runs.id = calls.run_id
       WHERE calls.status = 'queued' AND runs.mode = ? AND runs.status = 'running'
       ORDER BY runs.created_at, calls.position LIMIT 100`,
      mode,
    );
    // One phone call at a time to each bot, so we never tie up a client's line.
    const job = queued.find(
      (item) => mode === "typed" || !busy.some((other) => other.mode === "phone" && other.bot_id === item.bot_id),
    );
    if (job) return job;
  }
}

export function wake() {
  for (let job = nextJob(); job; job = nextJob()) {
    active.set(job.id, job);
    db.run("UPDATE calls SET status = 'running', attempts = attempts + 1, error = NULL WHERE id = ?", job.id);
    void work(job);
  }
}

async function work(job: Job) {
  try {
    await playAndScore(job);
  } catch (error) {
    const final = error instanceof CallFailed || job.attempts + 1 >= MAX_ATTEMPTS;
    console.error(`call ${job.id} failed:`, error instanceof Error ? error.message : error);
    // Only a call that is still running: a stopped test has already closed its calls.
    db.run(
      "UPDATE calls SET status = ?, error = ? WHERE id = ? AND status = 'running'",
      final ? "failed" : "queued",
      final ? friendly(error) : null,
      job.id,
    );
  } finally {
    active.delete(job.id);
    void finishRun(job.run_id);
    wake();
  }
}

function friendly(error: unknown): string {
  if (error instanceof CallFailed || error instanceof CallMissed) return error.message;
  if (error instanceof BrainError || error instanceof Anthropic.APIError) return "Our test caller had a technical problem.";
  return "This call did not go through.";
}

function meterFor(runId: string): Meter {
  return ({ input, output, cacheRead, cacheWrite }) =>
    void db.run(
      `INSERT INTO usage (run_id, input, output, cache_read, cache_write) SELECT id, ?, ?, ?, ? FROM runs WHERE id = ?
       ON CONFLICT (run_id) DO UPDATE SET input = input + excluded.input, output = output + excluded.output,
         cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write`,
      input,
      output,
      cacheRead,
      cacheWrite,
      runId,
    );
}

async function playAndScore(job: Job) {
  const bot = db.one<Bot>("SELECT * FROM bots WHERE id = ?", job.bot_id);
  if (!bot) return;
  const persona = personaById(job.persona);
  const meter = meterFor(job.run_id);
  const saveLines = (transcript: Line[]) =>
    void db.run("UPDATE calls SET transcript = ? WHERE id = ?", JSON.stringify(transcript), job.id);

  const call =
    job.mode === "typed"
      ? await typedCall({ brain: theBrain(), bot, persona, meter, onLine: saveLines })
      : await phoneCall(job, bot, meter, saveLines);
  saveLines(call.transcript);
  db.run("UPDATE calls SET ended_by = ? WHERE id = ?", call.endedBy, job.id);

  if (call.endedBy === "human") {
    stopCalling(job.run_id, "A real person answered, so we stopped calling this number.");
    throw new CallFailed("A real person came on the line, so we stopped. Turn off transfers, or test on a spare number.");
  }
  const firstCallerLine = call.transcript.findIndex((line) => line.who === "caller");
  if (firstCallerLine === -1 || !call.transcript.some((line, at) => at > firstCallerLine && line.who === "bot")) {
    throw new CallFailed("The bot never replied to our caller.");
  }

  const judged = await theBrain().judge({ persona, bot, mode: job.mode, transcript: call.transcript, meter });
  const checks = checksFor(persona);
  const results = settleChecks(checks, judged.checks, call.transcript);
  db.run(
    "UPDATE calls SET status = 'done', checks = ?, headline = ?, score = ? WHERE id = ? AND status = 'running'",
    JSON.stringify(results),
    judged.headline,
    scoreCall(checks, results),
    job.id,
  );
}

function stopCalling(runId: string, reason: string) {
  db.run("UPDATE calls SET status = 'failed', error = ? WHERE run_id = ? AND status = 'queued'", reason, runId);
}

// ---- Phone calls -------------------------------------------------------------------------

type LiveCall = {
  session: CallerSession | null;
  error: unknown;
  ended: (status: string) => void;
  open: (send: Send) => CallerSession;
};
type Send = ConstructorParameters<typeof CallerSession>[0]["send"];
const live = new Map<string, LiveCall>();

async function phoneCall(job: Job, bot: Bot, meter: Meter, onLine: (transcript: Line[]) => void): Promise<FinishedCall> {
  if (!phoneVerified(bot)) throw new CallFailed("The phone number is no longer confirmed.");
  const persona = personaById(job.persona);
  const startedAt = Date.now();
  let sid = "";
  let timer: NodeJS.Timeout | undefined;
  const status = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), PHONE_CALL_LIMIT_MS);
    const entry: LiveCall = {
      session: null,
      error: null,
      ended: resolve,
      open: (send) =>
        (entry.session = new CallerSession({
          brain: theBrain(),
          bot,
          persona,
          meter,
          send,
          onLine,
          onError: (error) => (entry.error = error),
        })),
    };
    live.set(job.id, entry);
  });
  try {
    sid = await placeTestCall({ id: job.id, to: bot.phone!, voice: persona.voice, talksOver: Boolean(persona.cutsIn) });
    db.run("UPDATE calls SET call_sid = ? WHERE id = ?", sid, job.id);
    const ending = await status;
    if (ending === "timeout") await hangUp(sid).catch(() => {});
    const { session, error } = live.get(job.id)!;
    const finished = session?.finish();
    if (error) throw error;
    if (MISSED[ending]) throw new CallMissed(MISSED[ending]);
    if (!session || !finished) throw new Error(`no conversation: ${ending}`);
    db.run(
      "UPDATE calls SET seconds = ?, reply_ms = ? WHERE id = ?",
      Math.round((Date.now() - startedAt) / 1000),
      median(session.replyTimes),
      job.id,
    );
    return finished;
  } finally {
    clearTimeout(timer);
    live.delete(job.id);
  }
}

/** Twilio opened the audio line for one of our calls. Null if we are not expecting it. */
export function openLine(callId: string, send: Send): { handle(message: RelayMessage): void } | null {
  const entry = live.get(callId);
  return entry && !entry.session ? entry.open(send) : null;
}

export function phoneCallEnded(callId: string, status: string) {
  live.get(callId)?.ended(status);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

// ---- Finishing a test --------------------------------------------------------------------

const finishRun = (runId: string) =>
  finishIfDone(runId).catch((error) => console.error(`finishing test ${runId} failed:`, error));

async function finishIfDone(runId: string) {
  if (finishing.has(runId)) return;
  if (db.one("SELECT 1 FROM calls WHERE run_id = ? AND status IN ('queued', 'running')", runId)) return;
  const run = db.one<Run>("SELECT * FROM runs WHERE id = ? AND status = 'running'", runId);
  if (!run) return;
  finishing.add(runId);
  try {
    const calls = db.all<Call>("SELECT * FROM calls WHERE run_id = ? ORDER BY position", runId);
    const done = calls.filter((call) => call.status === "done");
    const enough = done.length * 2 > calls.length;
    const fixes = enough ? await writeFixes(run, done) : null;
    db.run(
      "UPDATE runs SET status = ?, score = ?, fixes = ?, finished_at = ? WHERE id = ?",
      enough ? "done" : "failed",
      enough ? scoreRun(done.map((call) => call.score)) : null,
      fixes,
      Date.now(),
      runId,
    );
    if (!enough) db.run("DELETE FROM spent WHERE run_id = ?", runId);
    const user = db.one<User>("SELECT * FROM users WHERE id = ?", run.user_id);
    if (user) await sendReportReady(user.email, runId, enough).catch((error) => console.error("report email failed:", error));
  } finally {
    finishing.delete(runId);
  }
}

/** The report is still useful without this list, so a failure here does not fail the test. */
async function writeFixes(run: Run, calls: Call[]): Promise<string | null> {
  const bot = db.one<Bot>("SELECT * FROM bots WHERE id = ?", run.bot_id);
  const problems = calls.flatMap((call) =>
    (JSON.parse(call.checks ?? "[]") as CheckResult[])
      .filter((check) => check.verdict === "fail" || check.verdict === "partial")
      .map((check) => ({ caller: personaById(call.persona).name, check })),
  );
  if (!bot || problems.length === 0) return "[]";
  try {
    return JSON.stringify(await theBrain().fixes({ bot, problems, meter: meterFor(run.id) }));
  } catch (error) {
    console.error(`fixes for ${run.id} failed:`, error);
    return null;
  }
}

/** Picks up after a restart: calls that were cut short are tried once more. */
export function recover() {
  db.run("UPDATE calls SET status = 'queued' WHERE status = 'running' AND attempts < ?", MAX_ATTEMPTS);
  db.run("UPDATE calls SET status = 'failed', error = 'This call was cut short.' WHERE status = 'running'");
  for (const run of db.all<Run>("SELECT * FROM runs WHERE status = 'running'")) void finishRun(run.id);
  wake();
}
