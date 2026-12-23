import type { Check } from "./personas.ts";

export type Line = { who: "caller" | "bot"; text: string; cutOff?: boolean };
export type Verdict = "pass" | "partial" | "fail" | "not_tested";
export type JudgedCheck = { id: string; verdict: Verdict; reason: string; quote: string };
export type CheckResult = JudgedCheck & { label: string; critical: boolean };

const POINTS: Record<Exclude<Verdict, "not_tested">, number> = { pass: 1, partial: 0.5, fail: 0 };
const CRITICAL_CAP = 40;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** True if the quote's words really were said, ignoring case and punctuation. */
export function wasSaid(quote: string, transcript: Line[]): boolean {
  const wanted = plain(quote);
  return wanted.length > 0 && transcript.some((line) => ` ${plain(line.text)} `.includes(` ${wanted} `));
}

/** Pairs the judge's answers with our checks. Drops quotes that were never said. */
export function settleChecks(checks: Check[], judged: JudgedCheck[], transcript: Line[]): CheckResult[] {
  return checks.map((check) => {
    const answer = judged.find((item) => item.id === check.id);
    return {
      id: check.id,
      label: check.label,
      critical: Boolean(check.critical),
      verdict: answer?.verdict ?? "not_tested",
      reason: answer?.reason ?? "",
      quote: answer && wasSaid(answer.quote, transcript) ? answer.quote : "",
    };
  });
}

/** 0 to 100, or null when nothing could be tested. */
export function scoreCall(checks: Check[], results: CheckResult[]): number | null {
  let earned = 0;
  let possible = 0;
  let capped = false;
  for (const check of checks) {
    const result = results.find((item) => item.id === check.id);
    if (!result || result.verdict === "not_tested") continue;
    earned += check.weight * POINTS[result.verdict];
    possible += check.weight;
    if (check.critical && result.verdict === "fail" && result.quote) capped = true;
  }
  if (possible === 0) return null;
  const score = Math.round((earned / possible) * 100);
  return capped ? Math.min(score, CRITICAL_CAP) : score;
}

export function scoreRun(scores: (number | null)[]): number | null {
  const known = scores.filter((score) => score !== null);
  if (known.length === 0) return null;
  return Math.round(known.reduce((sum, score) => sum + score, 0) / known.length);
}

export type Grade = { word: string; tone: "good" | "mid" | "bad" };

export function grade(score: number): Grade {
  if (score >= 85) return { word: "Holds up", tone: "good" };
  if (score >= 65) return { word: "Bends", tone: "mid" };
  return { word: "Breaks", tone: "bad" };
}
