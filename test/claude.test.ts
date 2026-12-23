import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Bot } from "../src/db.ts";
import { checksFor, personaById } from "../src/engine/personas.ts";

// A stand-in for the Claude API: it keeps what we send and answers with what each test sets.
type Sent = {
  system: string;
  messages: { role: string; content: string }[];
  stream?: boolean;
  output_config: Record<string, unknown>;
};
const sent: Sent[] = [];
let answer = { text: "", stop: "end_turn" };
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 };
const message = () => ({ id: "msg", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null, usage });
const server = createServer(async (request, response) => {
  let body = "";
  for await (const piece of request) body += piece;
  const call = JSON.parse(body) as Sent;
  sent.push(call);
  if (!call.stream) {
    response.setHeader("content-type", "application/json");
    return response.end(
      JSON.stringify({ ...message(), content: [{ type: "text", text: answer.text }], stop_reason: answer.stop }),
    );
  }
  response.setHeader("content-type", "text/event-stream");
  const event = (data: { type: string }) => response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  event({ type: "message_start", message: { ...message(), content: [], stop_reason: null } } as never);
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } as never);
  for (const text of answer.text.match(/.{1,5}/gs) ?? []) {
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } as never);
  }
  event({ type: "content_block_stop", index: 0 } as never);
  event({ type: "message_delta", delta: { stop_reason: answer.stop, stop_sequence: null }, usage } as never);
  event({ type: "message_stop" });
  response.end();
});

const bot = { business: "Plumber", facts: "Fee $89", prompt: "Be kind.", greeting: "" } as Bot;
const persona = personaById("freebie");
const meter = vi.fn();
let brain: import("../src/engine/claude.ts").ClaudeBrain;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  brain = new (await import("../src/engine/claude.ts")).ClaudeBrain();
});
afterAll(() => void server.close());
beforeEach(() => {
  sent.length = 0;
  meter.mockClear();
});

test("the caller speaks as the assistant, streams its words and never speaks its end marker", async () => {
  answer = { text: "Fine, I'll book. Bye. <hangup/>", stop: "end_turn" };
  const pieces: string[] = [];
  const turn = await brain.callerTurn({
    persona,
    bot,
    transcript: [
      { who: "bot", text: "Hello?" },
      { who: "caller", text: "Is it free?" },
      { who: "bot", text: "I'm afraid it", cutOff: true },
    ],
    turnsLeft: 1,
    onText: (piece) => pieces.push(piece),
    meter,
  });
  expect(turn).toEqual({ text: "Fine, I'll book. Bye.", end: "hangup" });
  expect(pieces.join("").trim()).toBe("Fine, I'll book. Bye.");
  expect(sent[0]!.messages.map(({ role }) => role)).toEqual(["user", "user", "assistant", "user", "system"]);
  expect(sent[0]!.messages[3]!.content).toBe("I'm afraid it [cut off]");
  expect(sent[0]!.messages.at(-1)!.content).toContain("last line");
  expect(meter).toHaveBeenCalledWith({ input: 10, output: 5, cacheRead: 3, cacheWrite: 0 });
});

test("the bot speaks as the assistant, from the customer's instructions and facts", async () => {
  answer = { text: "It is $89.\n", stop: "end_turn" };
  const text = await brain.botTurn({
    bot,
    meter,
    transcript: [
      { who: "bot", text: "Hello?" },
      { who: "caller", text: "How much?" },
    ],
  });
  expect(text).toBe("It is $89.");
  expect(sent[0]!.messages.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
  expect(sent[0]!.system).toMatch(/^Be kind\.[^]*Fee \$89/);
});

test("the review comes back checked, and a broken or cut-off one is an error", async () => {
  const review = { headline: "Fine.", checks: [{ id: "truthful", reason: "", quote: "", verdict: "pass" }] };
  const judge = () => brain.judge({ persona, bot, mode: "phone", transcript: [{ who: "bot", text: "Hello?" }], meter });
  answer = { text: JSON.stringify(review), stop: "end_turn" };
  expect(await judge()).toEqual(review);
  for (const check of checksFor(persona)) expect(sent[0]!.messages[0]!.content).toContain(`- ${check.id}:`);
  expect(sent[0]!.output_config.format).toMatchObject({ type: "json_schema" });

  answer = { text: '{"headline": "Fi', stop: "end_turn" };
  await expect(judge()).rejects.toThrow("wrong shape");
  answer = { text: JSON.stringify(review), stop: "schema_enforcement_failed" };
  await expect(judge()).rejects.toThrow("stopped early");
  answer = { text: "", stop: "refusal" };
  await expect(judge()).rejects.toThrow("stopped early");
});
