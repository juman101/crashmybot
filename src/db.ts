import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "./config.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  agency_name TEXT NOT NULL DEFAULT '',
  stripe_customer_id TEXT UNIQUE,
  stripe_subscription_id TEXT,
  subscription_status TEXT,
  period_start INTEGER,
  period_end INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_tokens (
  hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  business TEXT NOT NULL,
  facts TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  greeting TEXT NOT NULL DEFAULT '',
  phone TEXT,
  phone_code TEXT,
  phone_verified_at INTEGER,
  consent_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bots_user ON bots(user_id);
CREATE TABLE IF NOT EXISTS verifications (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL,
  heard TEXT NOT NULL DEFAULT '',
  call_sid TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('typed','phone')),
  plan TEXT NOT NULL CHECK (plan IN ('free','pro')),
  status TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  demo INTEGER NOT NULL DEFAULT 0,
  score INTEGER,
  fixes TEXT,
  share_token TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS runs_user ON runs(user_id, created_at);
CREATE INDEX IF NOT EXISTS runs_bot ON runs(bot_id, created_at);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  persona TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  transcript TEXT NOT NULL DEFAULT '[]',
  ended_by TEXT,
  checks TEXT,
  headline TEXT,
  score INTEGER,
  reply_ms INTEGER,
  seconds INTEGER,
  call_sid TEXT,
  recording_sid TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS calls_run ON calls(run_id, position);
CREATE INDEX IF NOT EXISTS calls_status ON calls(status);
-- Tests used from the plan. Kept apart from runs, so that deleting a bot or a report does not hand a test back.
CREATE TABLE IF NOT EXISTS spent (
  run_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  plan TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS spent_user ON spent(user_id, at);
CREATE TABLE IF NOT EXISTS usage (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_key ON rate_limits(key, at);
`;

export type User = {
  id: string;
  email: string;
  agency_name: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string | null;
  period_start: number | null;
  period_end: number | null;
  created_at: number;
};
export type Bot = {
  id: string;
  user_id: string;
  name: string;
  business: string;
  facts: string;
  prompt: string;
  greeting: string;
  phone: string | null;
  phone_code: string | null;
  phone_verified_at: number | null;
  consent_at: number | null;
  created_at: number;
};
export type Verification = {
  id: string;
  bot_id: string;
  phone: string;
  code: string;
  status: "calling" | "passed" | "failed";
  heard: string;
  call_sid: string | null;
  created_at: number;
};
export type Run = {
  id: string;
  bot_id: string;
  user_id: string;
  mode: "typed" | "phone";
  plan: "free" | "pro";
  status: "running" | "done" | "failed";
  demo: number;
  score: number | null;
  fixes: string | null;
  share_token: string | null;
  created_at: number;
  finished_at: number | null;
};
export type Call = {
  id: string;
  run_id: string;
  position: number;
  persona: string;
  status: "queued" | "running" | "done" | "failed";
  attempts: number;
  transcript: string;
  ended_by: string | null;
  checks: string | null;
  headline: string | null;
  score: number | null;
  reply_ms: number | null;
  seconds: number | null;
  call_sid: string | null;
  recording_sid: string | null;
  error: string | null;
};

function open(): DatabaseSync {
  const inMemory = process.env.VITEST === "true";
  if (!inMemory) mkdirSync(config.dataDir, { recursive: true });
  const database = new DatabaseSync(inMemory ? ":memory:" : path.join(config.dataDir, "crashmybot.db"));
  database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  database.exec(SCHEMA);
  return database;
}

const database = open();

export const db = {
  one<T>(sql: string, ...values: SQLInputValue[]): T | undefined {
    return database.prepare(sql).get(...values) as T | undefined;
  },
  all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return database.prepare(sql).all(...values) as T[];
  },
  /** Returns how many rows changed. */
  run(sql: string, ...values: SQLInputValue[]): number {
    return Number(database.prepare(sql).run(...values).changes);
  },
  /** The work must be synchronous: nothing else can run between its statements. */
  transaction<T>(work: () => T): T {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  },
};
