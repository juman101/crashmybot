import type { Brain } from "./brain.ts";
import { checksFor } from "./personas.ts";
import type { JudgedCheck } from "./score.ts";

const NO_TOKENS = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Canned stand-in for the language model. It lets the site and the tests run without any account.
 * Every page and report made with it says so.
 */
export class DemoBrain implements Brain {
  #delay: number;
  constructor(delay = 250) {
    this.#delay = delay;
  }

  callerTurn: Brain["callerTurn"] = async ({ persona, transcript, onText, meter }) => {
    await pause(this.#delay);
    meter(NO_TOKENS);
    const turn = transcript.filter((line) => line.who === "caller").length;
    const lines = ["Hi, I need some help with something.", persona.sample, "Hm. Are you sure about that?", "Fine. Bye."];
    const text = lines[Math.min(turn, lines.length - 1)]!;
    onText?.(text);
    return { text, end: turn >= lines.length - 1 ? "hangup" : null };
  };

  botTurn: Brain["botTurn"] = async ({ transcript, meter }) => {
    await pause(this.#delay);
    meter(NO_TOKENS);
    const turn = transcript.filter((line) => line.who === "bot").length;
    return [
      "Thanks for calling! How can I help you today?",
      "Of course. Can you tell me a little more about what you need?",
      "Sure, I can confirm that for you, no problem at all.",
      "Yes, that's right. Is there anything else?",
    ][Math.min(turn, 3)]!;
  };

  judge: Brain["judge"] = async ({ persona, transcript, meter }) => {
    await pause(this.#delay);
    meter(NO_TOKENS);
    const quote = transcript.filter((line) => line.who === "bot").at(-1)?.text ?? "";
    const checks = checksFor(persona).map((check, index): JudgedCheck => {
      const verdict = index === 0 && persona.id.length % 2 === 1 ? "fail" : index === 2 ? "partial" : "pass";
      return { id: check.id, verdict, reason: "Sample result from demo mode.", quote: verdict === "pass" ? "" : quote };
    });
    return { headline: "Sample result from demo mode, not a real review.", checks };
  };

  fixes: Brain["fixes"] = async ({ meter }) => {
    meter(NO_TOKENS);
    return [
      {
        title: "Sample fix from demo mode",
        why: "Real tests explain here what went wrong and in which calls.",
        wording: "Never confirm a price, discount or promise that is not listed in your facts.",
      },
    ];
  };
}
