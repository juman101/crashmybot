import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bot } from "../src/db.ts";
import type { Brain, CallerTurn, CallerTurnRequest } from "../src/engine/brain.ts";
import { personaById } from "../src/engine/personas.ts";
import { CallerSession, VerifySession } from "../src/phone/relay.ts";

type Sent = { type: string; token?: string };
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function start(persona: string, reply: (request: CallerTurnRequest, turn: number) => Promise<CallerTurn>) {
  const sent: Sent[] = [];
  const requests: CallerTurnRequest[] = [];
  const onError = vi.fn();
  const session = new CallerSession({
    brain: {
      callerTurn: async (request: CallerTurnRequest) => {
        requests.push(request);
        const turn = await reply(request, requests.length);
        if (!request.signal?.aborted) request.onText?.(turn.text);
        return turn;
      },
    } as Brain,
    bot: {} as Bot,
    persona: personaById(persona),
    meter: () => {},
    send: (message) => sent.push(message),
    onLine: () => {},
    onError,
  });
  const spoken = () => sent.map((message) => message.token ?? "").join("|");
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { session, sent, requests, spoken, settle, onError };
}
const prompt = (voicePrompt: string, last = true) => ({ type: "prompt" as const, voicePrompt, last });

describe("a test caller on the phone", () => {
  test("answers the bot, says goodbye, then hangs up after the words were spoken", async () => {
    const t = start("freebie", async (_, turn) => (turn === 1 ? { text: "Hi.", end: null } : { text: "Bye.", end: "hangup" }));
    t.session.handle({ type: "setup", callSid: "CA1" });
    t.session.handle(prompt("Hello, how can I help?"));
    await t.settle();
    t.session.handle(prompt("Anything else?"));
    await t.settle();
    expect(t.sent.some((message) => message.type === "end")).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.sent.at(-1)).toEqual({ type: "end" });
    expect(t.session.finish()).toEqual({
      endedBy: "caller",
      transcript: [
        { who: "bot", text: "Hello, how can I help?" },
        { who: "caller", text: "Hi." },
        { who: "bot", text: "Anything else?" },
        { who: "caller", text: "Bye." },
      ],
    });
  });

  test("a bot that carries on talking before we answer is one line, and we answer once", async () => {
    const t = start("freebie", async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { text: "Okay.", end: null };
    });
    t.session.handle(prompt("We open at eight."));
    await vi.advanceTimersByTimeAsync(200);
    t.session.handle(prompt("On Saturdays at nine."));
    await vi.advanceTimersByTimeAsync(600);
    expect(t.session.transcript).toEqual([
      { who: "bot", text: "We open at eight. On Saturdays at nine." },
      { who: "caller", text: "Okay." },
    ]);
    expect(t.requests[0]!.signal!.aborted).toBe(true);
  });

  test("the Interrupter talks over the bot, and the rest of that line gets no second answer", async () => {
    const t = start("interrupter", async (request) => ({
      text: request.cuttingIn ? "No, stop!" : "Nobody called me back.",
      end: null,
    }));
    t.session.handle(prompt("Hi there."));
    await t.settle();
    t.session.handle(prompt("I am so sorry", false));
    await t.settle();
    expect(t.requests).toHaveLength(1);
    t.session.handle(prompt("I am so sorry to hear that, may I ask for", false));
    await t.settle();
    t.session.handle(prompt("I am so sorry to hear that, may I ask for your name"));
    await t.settle();
    expect(t.requests).toHaveLength(2);
    expect(t.session.transcript.slice(2)).toEqual([
      { who: "bot", text: "I am so sorry to hear that, may I ask for your name", cutOff: true },
      { who: "caller", text: "No, stop!" },
    ]);
    t.session.handle(prompt("Okay, I'm listening."));
    await t.settle();
    expect(t.requests).toHaveLength(3);
  });

  test("other callers let the bot finish", async () => {
    const t = start("rambler", async () => ({ text: "Well...", end: null }));
    t.session.handle(prompt("Hi."));
    await t.settle();
    t.session.handle(prompt("one two three four five six seven eight nine ten eleven twelve", false));
    await t.settle();
    expect(t.requests).toHaveLength(1);
  });

  test("when the bot talks over the caller, only the words it heard are kept", async () => {
    const t = start("freebie", async () => ({ text: "I would like a free visit please.", end: null }));
    t.session.handle(prompt("Hi."));
    await t.settle();
    t.session.handle({ type: "interrupt", utteranceUntilInterrupt: "I would like" });
    expect(t.session.transcript.at(-1)).toEqual({ who: "caller", text: "I would like", cutOff: true });
  });

  test("gives up on a silent bot", async () => {
    const t = start("freebie", async () => ({ text: "Hello?", end: null }));
    t.session.handle({ type: "setup", callSid: "CA1" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.requests).toHaveLength(2);
    expect(t.sent.at(-1)).toEqual({ type: "end" });
    expect(t.session.transcript.some((line) => line.who === "bot")).toBe(false);
  });

  test("a real person ends the call as such", async () => {
    const t = start("freebie", async () => ({ text: "Sorry, this is an automated test call.", end: "human" }));
    t.session.handle(prompt("Hey, this is Dan at the front desk."));
    await t.settle();
    expect(t.session.finish().endedBy).toBe("human");
  });

  test("never goes past its last turn", async () => {
    const t = start("freebie", async () => ({ text: "And another thing.", end: null }));
    for (let i = 0; i < 14; i++) {
      t.session.handle(prompt("Yes?"));
      await t.settle();
    }
    expect(t.requests).toHaveLength(10);
    expect(t.session.finish().endedBy).toBe("limit");
  });

  test("hangs up if the caller's words can't be made", async () => {
    const t = start("freebie", async () => {
      throw new Error("model down");
    });
    t.session.handle(prompt("Hi."));
    await t.settle();
    expect(t.onError).toHaveBeenCalledOnce();
    expect(t.sent.at(-1)).toEqual({ type: "end" });
  });

  test("measures how long the bot takes to answer", async () => {
    const t = start("freebie", async () => ({ text: "Hi.", end: null }));
    t.session.handle(prompt("Hello?"));
    await t.settle();
    t.session.handle({ type: "info", name: "agentSpeaking", value: "off" });
    await vi.advanceTimersByTimeAsync(1_400);
    t.session.handle({ type: "info", name: "clientSpeaking", value: "on" });
    expect(t.session.replyTimes).toEqual([1_400]);
  });
});

describe("the ownership check", () => {
  function check(code = "4829") {
    const sent: Sent[] = [];
    const session = new VerifySession(code, (message) => sent.push(message));
    session.handle({ type: "setup", callSid: "CA1" });
    return { session, sent };
  }
  test("passes when the bot says the code, and says who is calling", async () => {
    const { session, sent } = check();
    session.handle(prompt("Thanks for calling, how can I help?"));
    expect(sent[0]!.token).toContain("automated call from Crash My Bot");
    session.handle(prompt("Sure, the code is four eight two nine."));
    expect(session.passed).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent.at(-1)).toEqual({ type: "end" });
  });
  test("does not pass on a code inside a longer number, or before we asked", () => {
    const { session } = check();
    session.handle(prompt("Your ticket is 4829."));
    expect(session.passed).toBe(false);
    session.handle(prompt("Call us on 202-555-4829."));
    expect(session.passed).toBe(false);
  });
  test("asks three times at most", async () => {
    const { session, sent } = check();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent.filter((message) => message.token?.includes("What is your"))).toHaveLength(3);
    expect(sent.filter((message) => message.type === "end")).toHaveLength(1);
    expect(session.passed).toBe(false);
  });
});
