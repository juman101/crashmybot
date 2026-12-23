import type { Bot } from "../db.ts";
import type { Brain, Meter } from "../engine/brain.ts";
import type { Persona } from "../engine/personas.ts";
import type { Line } from "../engine/score.ts";
import { MAX_CALLER_TURNS, type FinishedCall } from "../engine/typed.ts";
import { digitGroups } from "./numbers.ts";

/** Messages from Twilio's Conversation Relay that we act on. */
export type RelayMessage =
  | { type: "setup"; callSid: string }
  | { type: "prompt"; voicePrompt: string; last?: boolean }
  | { type: "interrupt"; utteranceUntilInterrupt?: string }
  | { type: "info"; name?: string; value?: unknown }
  | { type: "error"; description?: string };
type Send = (message: { type: "text"; token: string; last: boolean } | { type: "end" }) => void;

const SILENCE_MS = 10_000;
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
/** A generous guess at how long a line takes to say. */
const speechMs = (text: string) => 1_500 + wordCount(text) * 400;

type CallerOptions = {
  brain: Brain;
  bot: Bot;
  persona: Persona;
  meter: Meter;
  send: Send;
  onLine: (transcript: Line[]) => void;
  onError: (error: unknown) => void;
};

/** Plays one difficult caller on a live phone call. */
export class CallerSession {
  readonly transcript: Line[] = [];
  readonly replyTimes: number[] = [];
  #o: CallerOptions;
  #turns = 0;
  #cutsLeft: number;
  /** The bot line we talked over, until its full text arrives. */
  #cutLine: Line | null = null;
  /** The reply being written, and the line it has started to say, if any. */
  #reply: { abort: AbortController; line: Line | null } | null = null;
  #silences = 0;
  #timer: NodeJS.Timeout | undefined;
  #callerStoppedAt = 0;
  #endedBy: FinishedCall["endedBy"] = "bot";
  #closing = false;

  constructor(options: CallerOptions) {
    this.#o = options;
    this.#cutsLeft = options.persona.cutsIn?.times ?? 0;
  }

  handle(message: RelayMessage) {
    if (this.#closing && message.type !== "info") return;
    switch (message.type) {
      case "setup":
        return this.#waitForBot(0);
      case "prompt":
        return message.last === false ? this.#botIsTalking(message.voicePrompt) : this.#botFinished(message.voicePrompt);
      case "interrupt":
        return this.#talkedOver(message.utteranceUntilInterrupt ?? "");
      case "info":
        return this.#speakerChanged(message);
      case "error":
        return this.#o.onError(new Error(`Conversation Relay: ${message.description ?? "unknown error"}`));
    }
  }

  /** Call once the line has closed. */
  finish(): FinishedCall {
    clearTimeout(this.#timer);
    this.#reply?.abort.abort();
    this.#closing = true;
    return { transcript: this.transcript, endedBy: this.#endedBy };
  }

  #changed() {
    this.#o.onLine(this.transcript);
  }

  #botIsTalking(soFar: string) {
    clearTimeout(this.#timer);
    const { cutsIn } = this.#o.persona;
    if (!cutsIn || this.#cutsLeft === 0 || this.#cutLine || this.#reply || this.#turns === 0) return;
    if (wordCount(soFar) < cutsIn.afterWords) return;
    this.#cutsLeft--;
    this.#cutLine = { who: "bot", text: soFar, cutOff: true };
    this.transcript.push(this.#cutLine);
    this.#changed();
    void this.#speak(true);
  }

  #botFinished(text: string) {
    clearTimeout(this.#timer);
    if (!text.trim()) return;
    this.#silences = 0;
    if (this.#cutLine) {
      // This is the rest of a line we already answered by cutting in.
      this.#cutLine.text = text;
      this.#cutLine = null;
      this.#changed();
      if (!this.#reply) this.#waitForBot(0);
      return;
    }
    const last = this.transcript.at(-1);
    // The bot carried on before we had said a word: treat it as one line and think again.
    if (this.#reply && !this.#reply.line && last?.who === "bot") last.text += ` ${text}`;
    else this.transcript.push({ who: "bot", text });
    this.#changed();
    void this.#speak(false);
  }

  #talkedOver(heard: string) {
    const line = this.transcript.findLast((item) => item.who === "caller");
    if (!line) return;
    const at = heard ? line.text.indexOf(heard.trim()) : -1;
    if (at >= 0) line.text = line.text.slice(0, at + heard.trim().length);
    line.cutOff = true;
    this.#changed();
  }

  // Twilio lists these events but not their exact shape, so nothing depends on them arriving.
  #speakerChanged({ name, value }: { name?: string; value?: unknown }) {
    if (name === "agentSpeaking" && value === "off") {
      this.#callerStoppedAt = Date.now();
      if (this.#closing) this.#end();
    }
    if (name === "clientSpeaking" && value === "on" && this.#callerStoppedAt) {
      this.replyTimes.push(Date.now() - this.#callerStoppedAt);
      this.#callerStoppedAt = 0;
    }
  }

  #waitForBot(extraMs: number) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#silences++;
      if (this.#silences >= 3) this.#end();
      else void this.#speak(false);
    }, SILENCE_MS + extraMs);
  }

  async #speak(cuttingIn: boolean) {
    if (this.#reply?.line) this.#reply.line.cutOff = true;
    this.#reply?.abort.abort();
    const abort = new AbortController();
    const reply: { abort: AbortController; line: Line | null } = { abort, line: null };
    this.#reply = reply;
    this.#callerStoppedAt = 0;
    try {
      const said = await this.#o.brain.callerTurn({
        persona: this.#o.persona,
        bot: this.#o.bot,
        transcript: this.transcript.map((line) => ({ ...line })),
        turnsLeft: MAX_CALLER_TURNS - this.#turns,
        cuttingIn,
        signal: abort.signal,
        meter: this.#o.meter,
        onText: (token) => {
          if (abort.signal.aborted) return;
          if (!reply.line) {
            reply.line = { who: "caller", text: "" };
            this.transcript.push(reply.line);
          }
          reply.line.text += token;
          this.#o.send({ type: "text", token, last: false });
        },
      });
      if (abort.signal.aborted) return;
      this.#reply = null;
      this.#turns++;
      this.#o.send({ type: "text", token: "", last: true });
      if (reply.line && !reply.line.cutOff) reply.line.text = said.text;
      this.#changed();

      if (said.end || this.#turns >= MAX_CALLER_TURNS) {
        this.#endedBy = said.end === "human" ? "human" : said.end ? "caller" : "limit";
        this.#closing = true;
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#end(), speechMs(said.text));
      } else {
        this.#waitForBot(speechMs(said.text));
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      this.#reply = null;
      this.#o.onError(error);
      this.#end();
    }
  }

  #end() {
    clearTimeout(this.#timer);
    this.#closing = true;
    this.#o.send({ type: "end" });
  }
}

const ASK = "What is your Crash My Bot code?";

/** Calls a bot once and asks for the code its owner was told to put in its instructions. */
export class VerifySession {
  heard = "";
  passed = false;
  #asked = 0;
  #timer: NodeJS.Timeout | undefined;
  #code: string;
  #send: Send;

  constructor(code: string, send: Send) {
    this.#code = code;
    this.#send = send;
  }

  handle(message: RelayMessage) {
    if (message.type === "setup") this.#askIn(4_000);
    if (message.type !== "prompt" || message.last === false || this.passed) return;
    this.heard = `${this.heard} ${message.voicePrompt}`.trim().slice(0, 1_000);
    this.passed = this.#asked > 0 && digitGroups(message.voicePrompt).includes(this.#code);
    if (this.passed) this.#say("Thank you, that is the right code. Goodbye.", true);
    else this.#ask();
  }

  finish() {
    clearTimeout(this.#timer);
  }

  #ask() {
    clearTimeout(this.#timer);
    if (this.#asked >= 3) return this.#say("Thank you. Goodbye.", true);
    this.#asked++;
    this.#say(
      this.#asked === 1
        ? `Hello. This is an automated call from Crash My Bot, to check who runs this phone assistant. ${ASK}`
        : ASK,
    );
    this.#askIn(15_000);
  }

  #askIn(ms: number) {
    this.#timer = setTimeout(() => this.#ask(), ms);
  }

  #say(token: string, thenEnd = false) {
    this.#send({ type: "text", token, last: true });
    if (!thenEnd) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#send({ type: "end" }), speechMs(token));
  }
}
