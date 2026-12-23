// Prints what recent tests cost you. Run it with "npm run costs".
import { config } from "./config.ts";
import { db } from "./db.ts";

/** Dollars per million tokens: input, output, cache read, cache write. December 2026 list prices. */
const TOKEN_PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-6": [4, 20, 0.2, 5],
  "claude-sonnet-5-6": [2, 10, 0.1, 2.5],
};
/** Twilio, US numbers: the call, Conversation Relay and recording. */
const PHONE_MINUTE = 0.014 + 0.07 + 0.0025;

type Row = {
  id: string;
  mode: string;
  plan: string;
  created_at: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  minutes: number;
};
const rows = db.all<Row>(
  `SELECT runs.id, runs.mode, runs.plan, runs.created_at, u.input, u.output, u.cache_read, u.cache_write,
     (SELECT COALESCE(SUM((seconds + 59) / 60), 0) FROM calls WHERE run_id = runs.id) AS minutes
   FROM runs JOIN usage u ON u.run_id = runs.id WHERE runs.demo = 0 ORDER BY runs.created_at DESC LIMIT 100`,
);
const prices = TOKEN_PRICES[config.model];
if (!prices) console.log(`No price is listed for ${config.model}, so the AI cost is left out.`);

const cost = (row: Row) => {
  const [input, output, read, write] = prices ?? [0, 0, 0, 0];
  const ai = (row.input * input + row.output * output + row.cache_read * read + row.cache_write * write) / 1e6;
  return { ai, phone: row.minutes * PHONE_MINUTE };
};
console.table(
  rows.map((row) => {
    const { ai, phone } = cost(row);
    return {
      test: row.id,
      date: new Date(row.created_at).toISOString().slice(0, 10),
      kind: `${row.plan} ${row.mode}`,
      ai: `$${ai.toFixed(2)}`,
      phone: `$${phone.toFixed(2)}`,
      total: `$${(ai + phone).toFixed(2)}`,
    };
  }),
);
