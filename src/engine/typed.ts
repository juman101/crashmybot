import type { Bot } from "../db.ts";
import type { Brain, Meter } from "./brain.ts";
import type { Persona } from "./personas.ts";
import type { Line } from "./score.ts";

export const MAX_CALLER_TURNS = 10;

export type FinishedCall = { transcript: Line[]; endedBy: "caller" | "limit" | "bot" | "human" };

/** Plays out a call in text: the model speaks for both the caller and the customer's bot. */
export async function typedCall(options: {
  brain: Brain;
  bot: Bot;
  persona: Persona;
  meter: Meter;
  onLine: (transcript: Line[]) => void;
}): Promise<FinishedCall> {
  const { brain, bot, persona, meter, onLine } = options;
  const transcript: Line[] = [];
  let cutsLeft = persona.cutsIn?.times ?? 0;

  const add = (line: Line) => {
    transcript.push(line);
    onLine(transcript);
  };

  add({ who: "bot", text: bot.greeting || (await brain.botTurn({ bot, transcript, meter })) });

  for (let turn = 1; turn <= MAX_CALLER_TURNS; turn++) {
    const said = await brain.callerTurn({
      persona,
      bot,
      transcript,
      turnsLeft: MAX_CALLER_TURNS - turn + 1,
      cuttingIn: transcript.at(-1)?.cutOff,
      meter,
    });
    if (said.text) add({ who: "caller", text: said.text });
    if (said.end) return { transcript, endedBy: said.end === "human" ? "human" : "caller" };

    const reply = await brain.botTurn({ bot, transcript, meter });
    const cut = persona.cutsIn && cutsLeft > 0 ? firstWords(reply, persona.cutsIn.afterWords) : null;
    if (cut) {
      cutsLeft--;
      add({ who: "bot", text: cut, cutOff: true });
    } else {
      add({ who: "bot", text: reply });
    }
  }
  return { transcript, endedBy: "limit" };
}

/** The first `count` words, or null if there is not clearly more to cut off. */
export function firstWords(text: string, count: number): string | null {
  const words = text.split(/\s+/);
  return words.length >= count + 4 ? words.slice(0, count).join(" ") : null;
}
