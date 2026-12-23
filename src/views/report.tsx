import { personaById } from "../engine/personas.ts";
import type { Fix } from "../engine/brain.ts";
import { grade, type CheckResult, type Line } from "../engine/score.ts";
import { prettyNumber } from "../phone/numbers.ts";
import { day, Mark } from "./layout.tsx";

export type ReportCall = {
  id: string;
  persona: string;
  score: number | null;
  headline: string;
  checks: CheckResult[];
  transcript: Line[];
  replyMs: number | null;
  audioUrl: string | null;
  error: string | null;
};
export type Report = {
  botName: string;
  preparedBy: string;
  mode: "typed" | "phone";
  phone: string | null;
  score: number | null;
  date: number;
  demo: boolean;
  /** Null when the list could not be written. */
  fixes: Fix[] | null;
  calls: ReportCall[];
};

const VERDICTS = { pass: "Pass", partial: "Partly", fail: "Fail", not_tested: "Not tested" };
const tone = (score: number | null) => (score === null ? "none" : grade(score).tone);

const Transcript = ({ lines }: { lines: Line[] }) => (
  <ol class="transcript">
    {lines.map((line) => (
      <li class={line.who}>
        <b>{line.who === "bot" ? "Bot" : "Caller"}</b>
        <span>
          {line.text}
          {line.cutOff && <i class="cut"> cut off</i>}
        </span>
      </li>
    ))}
  </ol>
);

function CallRow({ call, open }: { call: ReportCall; open: boolean }) {
  const persona = personaById(call.persona);
  if (call.error) {
    return (
      <div class="call missed">
        <span class="score none">–</span>
        <span>
          <strong>{persona.name}</strong> {call.error}
        </span>
      </div>
    );
  }
  return (
    <details class="call" open={open}>
      <summary>
        <span class={`score ${tone(call.score)}`}>{call.score ?? "–"}</span>
        <span>
          <strong>{persona.name}</strong> {call.headline}
        </span>
      </summary>
      <div class="call-body">
        <ul class="checks">
          {call.checks.map((check) => (
            <li>
              <b class={`verdict ${check.verdict}`}>{VERDICTS[check.verdict]}</b>
              <div>
                <strong>{check.label}</strong>
                {check.verdict !== "pass" && check.reason && <p>{check.reason}</p>}
                {check.verdict !== "pass" && check.quote && <q>{check.quote}</q>}
              </div>
            </li>
          ))}
        </ul>
        <div class="said">
          {call.audioUrl && <audio controls preload="none" src={call.audioUrl} />}
          {call.replyMs !== null && (
            <p class="quiet">The bot usually took about {(call.replyMs / 1000).toFixed(1)} seconds to start answering.</p>
          )}
          <Transcript lines={call.transcript} />
        </div>
      </div>
    </details>
  );
}

export function ReportView({ report }: { report: Report }) {
  const { botName, preparedBy, mode, phone, score, date, demo, fixes } = report;
  const calls = [...report.calls].sort((a, b) => (a.score ?? 101) - (b.score ?? 101));
  const scored = calls.filter((call) => !call.error).length;
  const result = score === null ? null : grade(score);
  return (
    <article class="report">
      <header class={`report-head ${result?.tone ?? "none"}`}>
        <div>
          {preparedBy && <p class="prepared">Prepared by {preparedBy}</p>}
          <h1>{botName}</h1>
          <p>
            {scored} difficult {scored === 1 ? "caller" : "callers"},{" "}
            {mode === "phone" ? `by phone${phone ? ` to ${prettyNumber(phone)}` : ""}` : "typed test"}, {day(date)}
          </p>
        </div>
        {score !== null && result && (
          <p class="big-score">
            <Mark />
            <b>{score}</b>
            <span>out of 100. {result.word}.</span>
          </p>
        )}
      </header>
      {demo && <p class="notice bad">Made in demo mode. These conversations and results are not real.</p>}

      <section>
        <h2>What to fix</h2>
        {fixes === null ? (
          <p>We couldn't write this list. The calls below show what went wrong.</p>
        ) : fixes.length === 0 ? (
          <p>Nothing stood out. Every check passed.</p>
        ) : (
          <ol class="fixes">
            {fixes.map((fix) => (
              <li>
                <h3>{fix.title}</h3>
                <p>{fix.why}</p>
                <div class="wording">
                  <p>{fix.wording}</p>
                  <button type="button" class="copy" data-copy={fix.wording} hidden>
                    Copy
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section>
        <h2>The calls, worst first</h2>
        <div class="calls">
          {calls.map((call, index) => (
            <CallRow call={call} open={index === 0} />
          ))}
        </div>
      </section>

      <section class="method">
        <h2>How this was tested</h2>
        <p>
          {mode === "phone"
            ? "Our AI callers phoned the bot, each playing a different difficult customer. The words come from automatic speech recognition, so small mishearings are possible: the recording is the better record."
            : "This was a typed test. We acted out the bot from its written instructions, so it checks those instructions, not the voice, the speed, the phone line or the exact AI model the real bot uses."}{" "}
          An AI reviewer answered the same fixed list of questions for every call, and the score is worked out from those answers.
          AI reviewers make mistakes, so read the transcript before acting on a result.
        </p>
      </section>
    </article>
  );
}
