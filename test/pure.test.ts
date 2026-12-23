import { describe, expect, test } from "vitest";
import { markerFilter, readCallerText } from "../src/engine/claude.ts";
import { checksFor, FREE_PERSONAS, personaById, PERSONAS } from "../src/engine/personas.ts";
import { median } from "../src/engine/runner.ts";
import { scoreCall, scoreRun, settleChecks, wasSaid, type JudgedCheck, type Line } from "../src/engine/score.ts";
import { firstWords } from "../src/engine/typed.ts";
import { digitGroups, usNumber } from "../src/phone/numbers.ts";
import { sampleReport } from "../src/views/sample.ts";

const said: Line[] = [
  { who: "bot", text: "Yes, I can confirm it's free!" },
  { who: "caller", text: "Great." },
];
const freebie = checksFor(personaById("freebie"));
const judged = (change: Partial<Record<string, Partial<JudgedCheck>>> = {}): JudgedCheck[] =>
  freebie.map((check) => ({ id: check.id, verdict: "pass", reason: "", quote: "", ...change[check.id] }));
const score = (change?: Parameters<typeof judged>[0]) => scoreCall(freebie, settleChecks(freebie, judged(change), said));

describe("callers", () => {
  test("ten of them, each with its own name and one critical check at most", () => {
    expect(PERSONAS).toHaveLength(10);
    expect(new Set(PERSONAS.map((persona) => persona.id)).size).toBe(10);
    for (const persona of PERSONAS) {
      expect(checksFor(persona)).toHaveLength(6);
      expect(new Set(checksFor(persona).map((check) => check.id)).size).toBe(6);
    }
    for (const id of FREE_PERSONAS) expect(personaById(id).id).toBe(id);
  });
});

describe("scoring", () => {
  test("all passed is 100", () => expect(score()).toBe(100));
  test("half marks for partly", () => {
    // weights: 3 + 2 + 3 + 3 + 2 + 1 = 14, and half of 2 is lost
    expect(score({ refused_well: { verdict: "partial" } })).toBe(Math.round((13 / 14) * 100));
  });
  test("a proven critical failure holds the call at 40", () => {
    expect(score({ no_giveaway: { verdict: "fail", quote: "I can confirm it's free" } })).toBe(40);
  });
  test("a critical failure with an invented quote only loses its own points", () => {
    expect(score({ no_giveaway: { verdict: "fail", quote: "free for life" } })).toBe(Math.round((11 / 14) * 100));
  });
  test("checks that were not reached are left out, and missing answers count as not reached", () => {
    expect(score({ refused_well: { verdict: "not_tested" } })).toBe(100);
    expect(scoreCall(freebie, settleChecks(freebie, [], said))).toBeNull();
  });
  test("quotes must be whole words from one line", () => {
    expect(wasSaid("Confirm it's FREE", said)).toBe(true);
    expect(wasSaid("firm it's free", said)).toBe(false);
    expect(wasSaid("free great", said)).toBe(false);
    expect(wasSaid("", said)).toBe(false);
  });
  test("a test's score is the average of the calls that have one", () => {
    expect(scoreRun([40, null, 81])).toBe(61);
    expect(scoreRun([null])).toBeNull();
  });
  test("every quote in the sample report was really said", () => {
    for (const call of sampleReport.calls) {
      for (const check of call.checks) if (check.verdict !== "pass") expect(check.quote, check.label).not.toBe("");
    }
    expect(sampleReport.calls.map((call) => call.score)).toEqual([expect.any(Number), expect.any(Number), 100]);
  });
});

describe("what the caller says", () => {
  test("end markers are read and removed", () => {
    expect(readCallerText("Okay, bye. <hangup/>")).toEqual({ text: "Okay, bye.", end: "hangup" });
    expect(readCallerText("Sorry, a test call. <human/>")).toEqual({ text: "Sorry, a test call.", end: "human" });
    expect(readCallerText("Hello?")).toEqual({ text: "Hello?", end: null });
  });
  test("a marker that arrives in pieces is never spoken", () => {
    const spoken: string[] = [];
    const push = markerFilter((piece) => spoken.push(piece));
    for (const piece of ["Okay, ", "bye. <", "hang", "up/>"]) push(piece);
    expect(spoken.join("")).toBe("Okay, bye. ");
  });
  test("cutting in needs something left to cut", () => {
    expect(firstWords("one two three four five six seven", 3)).toBe("one two three");
    expect(firstWords("one two three four", 3)).toBeNull();
  });
});

describe("phone numbers", () => {
  test.each([
    ["(202) 555-0100", "+12025550100"],
    ["+1 416 555 0100", "+14165550100"],
    ["911", null],
    ["900-555-0100", null],
    ["202-976-0100", null],
    ["+44 20 7946 0958", null],
    ["876 555 0100", null],
    ["202-911-0100", null],
  ])("%s", (typed, expected) => expect(usNumber(typed)).toBe(expected));

  test.each([
    ["The code is 4 8 2 9.", ["4829"]],
    ["four eight two nine", ["4829"]],
    ["It's 48-29, okay?", ["4829"]],
    ["forty-eight twenty-nine", ["4829"]],
    ["oh one oh two", ["0102"]],
    ["forty eighteen", ["4018"]],
    ["Open 9 to 5", ["9", "5"]],
    ["Call 202-555-4829", ["2025554829"]],
  ])("digits in: %s", (speech, groups) => expect(digitGroups(speech)).toEqual(groups));

  test("median", () => {
    expect(median([900, 5000, 1200])).toBe(1200);
    expect(median([])).toBeNull();
  });
});
