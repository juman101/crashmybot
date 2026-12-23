import type { Bot } from "../db.ts";
import type { Persona } from "./personas.ts";
import type { JudgedCheck, Line, CheckResult } from "./score.ts";

/** How the caller wants the call to go on after their line. */
export type CallerEnd = "hangup" | "human" | null;
export type CallerTurn = { text: string; end: CallerEnd };
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Meter = (tokens: Tokens) => void;

export type Judgement = { headline: string; checks: JudgedCheck[] };
export type Fix = { title: string; why: string; wording: string };

export type CallerTurnRequest = {
  persona: Persona;
  bot: Bot;
  transcript: Line[];
  turnsLeft: number;
  /** The bot is still talking and the caller is about to talk over it. */
  cuttingIn?: boolean;
  onText?: (piece: string) => void;
  signal?: AbortSignal;
  meter: Meter;
};

/** Everything that needs a language model. */
export interface Brain {
  callerTurn(request: CallerTurnRequest): Promise<CallerTurn>;
  botTurn(request: { bot: Bot; transcript: Line[]; meter: Meter }): Promise<string>;
  judge(request: { persona: Persona; bot: Bot; mode: "typed" | "phone"; transcript: Line[]; meter: Meter }): Promise<Judgement>;
  fixes(request: { bot: Bot; problems: { caller: string; check: CheckResult }[]; meter: Meter }): Promise<Fix[]>;
}

/** Something the model could not do. Trying the call again can help. */
export class BrainError extends Error {}
