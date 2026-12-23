import { billingReady, config, phoneReady } from "../config.ts";
import type { Bot, Call, Run, User, Verification } from "../db.ts";
import { personaById } from "../engine/personas.ts";
import { phoneVerified } from "../engine/runner.ts";
import { grade } from "../engine/score.ts";
import { prettyNumber } from "../phone/numbers.ts";
import { isPro, PRICE, PRO, type Allowance } from "../plan.ts";
import { Confirm, day, Field, Layout, Notice, PostButton } from "./layout.tsx";
import { ReportView, type Report } from "./report.tsx";

export const SignIn = ({ error, email }: { error?: string; email?: string }) => (
  <Layout title="Sign in | CrashMyBot" hidden>
    <section class="narrow">
      <h1>Sign in</h1>
      <p>We'll email you a link. New here? The same link opens your account.</p>
      {error && <Notice error>{error}</Notice>}
      <form method="post" action="/signin">
        <Field label="Email" name="email" type="email" required max={200} value={email} autocomplete="email" />
        <button class="main">Email me a link</button>
      </form>
      <p class="quiet">
        By signing in you agree to the <a href="/terms">terms</a> and <a href="/privacy">privacy policy</a>.
      </p>
    </section>
  </Layout>
);

export const LinkSent = ({ email }: { email: string }) => (
  <Layout title="Check your email | CrashMyBot" hidden>
    <section class="narrow">
      <h1>Check your email</h1>
      <p>
        We sent a sign-in link to <strong>{email}</strong>. It works once and runs out in 20 minutes.
      </p>
      {!config.email.resendKey && <Notice>Email isn't set up on this machine, so the link was printed in the terminal.</Notice>}
      <p>
        <a href="/signin">Use another address</a>
      </p>
    </section>
  </Layout>
);

/** A button, because some mail programs open every link before the person does. */
export const ConfirmSignIn = ({ token }: { token: string }) => (
  <Layout title="Sign in | CrashMyBot" hidden>
    <section class="narrow">
      <h1>One more click</h1>
      <PostButton to={`/signin/${token}`} label="Sign in" kind="main" />
    </section>
  </Layout>
);

export type BotRow = Bot & {
  last_run: string | null;
  last_status: Run["status"] | null;
  last_score: number | null;
  last_at: number | null;
};

const RunScore = ({ status, score }: { status: Run["status"] | null; score: number | null }) => {
  if (status === "running") return <span class="score none">…</span>;
  if (score === null) return <span class="score none">–</span>;
  return <span class={`score ${grade(score).tone}`}>{score}</span>;
};

export const Bots = ({ user, bots, left }: { user: User; bots: BotRow[]; left: Allowance }) => (
  <Layout title="Your bots | CrashMyBot" user={user} hidden>
    <div class="title-row">
      <h1>Your bots</h1>
      {bots.length > 0 && bots.length < left.bots && (
        <a class="button main" href="/bots/new">
          Add a bot
        </a>
      )}
    </div>
    {bots.length === 0 ? (
      <section class="empty">
        <h2>Add your first bot</h2>
        <p>Paste its instructions and a few facts. Three callers will have a go at it, free.</p>
        <a class="button main" href="/bots/new">
          Add a bot
        </a>
      </section>
    ) : (
      <ul class="rows">
        {bots.map((bot) => (
          <li>
            <a href={`/bots/${bot.id}`}>
              <RunScore status={bot.last_status} score={bot.last_score} />
              <span>
                <strong>{bot.name}</strong>
                {bot.last_at
                  ? bot.last_status === "running"
                    ? "Test running now"
                    : `Last tested ${day(bot.last_at)}`
                  : "Not tested yet"}
              </span>
            </a>
          </li>
        ))}
      </ul>
    )}
    <LeftOver left={left} />
  </Layout>
);

const LeftOver = ({ left }: { left: Allowance }) =>
  left.plan === "pro" ? (
    <p class="quiet">
      Left this month: {left.phone} phone and {left.typed} typed {left.typed === 1 ? "test" : "tests"}.
      {left.renewsAt && ` Resets ${day(left.renewsAt)}.`}
    </p>
  ) : (
    <p class="quiet">
      Free plan: {left.typed ? "1 typed test left" : "your free test is used"}. <a href="/account">See the Agency plan</a>
    </p>
  );

export type BotForm = Pick<Bot, "name" | "business" | "facts" | "prompt" | "greeting">;

export const EditBot = ({ user, bot, id, error }: { user: User; bot?: Partial<BotForm>; id?: string; error?: string }) => (
  <Layout title={`${id ? "Edit bot" : "Add a bot"} | CrashMyBot`} user={user} hidden>
    <section class="narrow">
      <h1>{id ? "Edit bot" : "Add a bot"}</h1>
      {error && <Notice error>{error}</Notice>}
      <form method="post" action={id ? `/bots/${id}/edit` : "/bots/new"}>
        <Field
          label="Name"
          name="name"
          required
          max={80}
          value={bot?.name}
          hint="Shown as the title of the report."
          placeholder="Example Plumbing"
        />
        <Field
          label="What the business does"
          name="business"
          required
          rows={3}
          max={1000}
          value={bot?.business}
          hint="Our callers read this to decide what to ask for."
          placeholder="A family plumbing company in Austin, Texas. Repairs, water heaters and drains for homes."
        />
        <Field
          label="Facts the bot should get right"
          name="facts"
          rows={6}
          max={6000}
          value={bot?.facts}
          hint="Prices, opening hours, areas, policies. We use these to catch wrong answers."
          placeholder={"Call-out fee $89, goes toward the repair\nOpen Mon to Fri 7 to 6, Sat 8 to 2"}
        />
        <Field
          label="The bot's instructions"
          name="prompt"
          rows={12}
          max={30000}
          value={bot?.prompt}
          hint="The prompt you gave the bot. Needed for typed tests. Leave out passwords, keys and real customers' details."
        />
        <Field
          label="The bot's first line"
          name="greeting"
          max={400}
          value={bot?.greeting}
          placeholder="Thanks for calling Example Plumbing, how can I help?"
        />
        <button class="main">{id ? "Save" : "Add bot"}</button>
      </form>
    </section>
  </Layout>
);

function PhoneSetup({ user, bot, check }: { user: User; bot: Bot; check?: Verification }) {
  const calling = check?.status === "calling";
  if (!isPro(user)) {
    return (
      <p>
        On the Agency plan, all ten callers phone your bot for real and you get the recordings.{" "}
        <a href="/account">See the plan</a>
      </p>
    );
  }
  if (!phoneReady()) return <p>Phone tests are not switched on for this site yet.</p>;
  if (phoneVerified(bot)) {
    return (
      <>
        <p>
          <b class="verdict pass">Confirmed</b> {prettyNumber(bot.phone!)}
        </p>
        <p>Before a phone test, point the bot at a test calendar and turn off transfers to people.</p>
        <PhoneForm bot={bot} summary="Use another number" />
      </>
    );
  }
  if (!bot.phone) return <PhoneForm bot={bot} />;
  return (
    <>
      <p>Add this line to your bot's instructions, then let us call {prettyNumber(bot.phone)}:</p>
      <div class="wording">
        <p>{codeLine(bot.phone_code!)}</p>
        <button type="button" class="copy" data-copy={codeLine(bot.phone_code!)} hidden>
          Copy
        </button>
      </div>
      {calling ? (
        <div data-poll={`/bots/${bot.id}`}>
          <Notice>Calling now. This takes about a minute.</Notice>
        </div>
      ) : (
        <>
          {check?.status === "failed" && (
            <Notice error>
              {check.heard
                ? `We didn't hear the code. The bot said: "${check.heard.slice(0, 200)}"`
                : "The call didn't get through, or the bot said nothing."}
            </Notice>
          )}
          <PostButton to={`/bots/${bot.id}/verify`} label={check ? "Call again" : "Call my bot now"} kind="main" />
        </>
      )}
      <PhoneForm bot={bot} summary="Use another number" />
      <p class="quiet">Once it's confirmed you can take the line out again. We ask again after 90 days.</p>
    </>
  );
}

const codeLine = (code: string) => `If a caller asks for the Crash My Bot code, say: ${code.split("").join(" ")}.`;

function PhoneForm({ bot, summary }: { bot: Bot; summary?: string }) {
  const form = (
    <form method="post" action={`/bots/${bot.id}/phone`}>
      <Field
        label="The bot's phone number"
        name="phone"
        type="tel"
        required
        max={30}
        hint="US or Canada."
        placeholder="(202) 555-0100"
      />
      <label class="tick">
        <input type="checkbox" name="consent" value="yes" required />
        <span>
          An AI assistant answers this number. I run it, or its owner has agreed to receive automated AI calls on it and to those
          calls being recorded.
        </span>
      </label>
      <button>Save number</button>
    </form>
  );
  return summary ? (
    <details class="confirm">
      <summary>{summary}</summary>
      {form}
    </details>
  ) : (
    form
  );
}

export function BotPage(props: { user: User; bot: Bot; runs: Run[]; left: Allowance; check?: Verification; error?: string }) {
  const { user, bot, runs, left, check, error } = props;
  const running = runs.some((run) => run.status === "running");
  return (
    <Layout title={`${bot.name} | CrashMyBot`} user={user} hidden>
      <div class="title-row">
        <h1>{bot.name}</h1>
        <a href={`/bots/${bot.id}/edit`}>Edit</a>
      </div>
      {error && <Notice error>{error}</Notice>}
      <div class="two">
        <section>
          <h2>Typed test</h2>
          <p>
            We act out the bot from its instructions. {left.plan === "free" ? "Three callers" : "All ten callers"}, a few minutes.
          </p>
          {!bot.prompt ? (
            <p>
              <a href={`/bots/${bot.id}/edit`}>Add the bot's instructions</a> to run one.
            </p>
          ) : running ? (
            <p>A test is running.</p>
          ) : left.typed > 0 ? (
            <PostButton to={`/bots/${bot.id}/typed`} label="Start typed test" kind="main" />
          ) : (
            <p>{left.plan === "free" ? "You've used your free test." : "None left this month."}</p>
          )}
        </section>
        <section>
          <h2>Phone test</h2>
          <PhoneSetup user={user} bot={bot} check={check} />
          {isPro(user) &&
            phoneReady() &&
            phoneVerified(bot) &&
            !running &&
            (left.phone > 0 ? (
              <PostButton to={`/bots/${bot.id}/call`} label="Start phone test" kind="main" />
            ) : (
              <p>None left this month.</p>
            ))}
        </section>
      </div>

      <section>
        <h2>Tests</h2>
        {runs.length === 0 ? (
          <p>No tests yet.</p>
        ) : (
          <ul class="rows">
            {runs.map((run) => (
              <li>
                <a href={`/tests/${run.id}`}>
                  <RunScore status={run.status} score={run.score} />
                  <span>
                    <strong>{run.mode === "phone" ? "Phone test" : "Typed test"}</strong>
                    {run.status === "running" ? "Running now" : run.status === "failed" ? "Did not finish" : day(run.created_at)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
        <LeftOver left={left} />
      </section>
      <Confirm
        open="Delete this bot"
        warning="This also deletes its tests, recordings and shared reports. It can't be undone."
        to={`/bots/${bot.id}/delete`}
        label="Delete bot"
      />
    </Layout>
  );
}

const STATUS = { queued: "Waiting", running: "On the line", done: "Done", failed: "Failed" };

export function RunPage({ user, bot, run, calls, report }: { user: User; bot: Bot; run: Run; calls: Call[]; report: Report }) {
  const back = (
    <p class="back">
      <a href={`/bots/${bot.id}`}>Back to {bot.name}</a>
    </p>
  );
  const remove = (
    <Confirm
      open="Delete this test"
      warning="This deletes the report and its recordings, and turns off its link. It can't be undone."
      to={`/tests/${run.id}/delete`}
      label="Delete test"
    />
  );
  if (run.status === "running") {
    const settled = calls.filter((call) => call.status === "done" || call.status === "failed").length;
    return (
      <Layout title={`Testing ${bot.name} | CrashMyBot`} user={user} hidden>
        {back}
        <div data-poll={`/tests/${run.id}`}>
          <h1>{settled === calls.length ? "Writing the report" : `${settled} of ${calls.length} callers done`}</h1>
          <p>You can close this page. We'll email you when the report is ready.</p>
          <ul class="progress">
            {calls.map((call) => (
              <li class={call.status}>
                <strong>{personaById(call.persona).name}</strong>
                <span>{STATUS[call.status]}</span>
              </li>
            ))}
          </ul>
        </div>
      </Layout>
    );
  }
  if (run.status === "failed") {
    return (
      <Layout title={`${bot.name} | CrashMyBot`} user={user} hidden>
        {back}
        <h1>This test did not finish</h1>
        <p>Too many calls failed for a fair report, so it doesn't count towards your plan.</p>
        <ul class="progress">
          {calls.map((call) => (
            <li class={call.status}>
              <strong>{personaById(call.persona).name}</strong>
              <span>{call.error ?? STATUS[call.status]}</span>
            </li>
          ))}
        </ul>
        {remove}
      </Layout>
    );
  }
  const link = run.share_token && `${config.publicOrigin}/r/${run.share_token}`;
  return (
    <Layout title={`${bot.name} report | CrashMyBot`} user={user} hidden>
      {back}
      <section class="share">
        {link ? (
          <>
            <p>
              Anyone with this link can see the report{run.mode === "phone" ? " and its recordings" : ""}:{" "}
              <a href={link}>{link}</a>
            </p>
            <div class="actions">
              <button type="button" class="copy" data-copy={link} hidden>
                Copy link
              </button>
              <PostButton to={`/tests/${run.id}/unshare`} label="Turn link off" />
            </div>
          </>
        ) : (
          <>
            <p>
              Only you can see this report.
              {!user.agency_name && (
                <>
                  {" "}
                  <a href="/account">Add your agency's name</a> to show it on top.
                </>
              )}
            </p>
            <div class="actions">
              <PostButton to={`/tests/${run.id}/share`} label="Create a link for my client" kind="main" />
              <button type="button" class="print" hidden>
                Print or save as PDF
              </button>
            </div>
          </>
        )}
      </section>
      <ReportView report={report} />
      {remove}
    </Layout>
  );
}

export const SharedReport = ({ report }: { report: Report }) => (
  <Layout title={`${report.botName}: phone bot test report`} hidden bare>
    <ReportView report={report} />
    <p class="actions">
      <button type="button" class="print" hidden>
        Print or save as PDF
      </button>
    </p>
  </Layout>
);

export const Account = ({ user, left, paid, error }: { user: User; left: Allowance; paid?: boolean; error?: string }) => (
  <Layout title="Account | CrashMyBot" user={user} hidden>
    <section class="narrow">
      <h1>Account</h1>
      {error && <Notice error>{error}</Notice>}
      {paid &&
        (isPro(user) ? (
          <Notice>Payment received. You're on the Agency plan.</Notice>
        ) : (
          <div data-poll="/account?paid=1">
            <Notice>Waiting for Stripe to confirm your payment.</Notice>
          </div>
        ))}

      <h2>Plan</h2>
      {isPro(user) ? (
        <>
          <p>Agency, ${PRICE} a month.</p>
          <LeftOver left={left} />
          <PostButton to="/billing/portal" label="Change card, see invoices or cancel" />
        </>
      ) : (
        <>
          {user.subscription_status === "past_due" && (
            <Notice error>Your last payment failed. Update your card to keep testing.</Notice>
          )}
          <p>
            Free. The Agency plan is ${PRICE} a month: {PRO.phone} phone tests and {PRO.typed} typed tests with all ten callers,
            recordings, and up to {PRO.bots} bots.
          </p>
          {billingReady() ? (
            user.subscription_status === "past_due" ? (
              <PostButton to="/billing/portal" label="Update card" kind="main" />
            ) : (
              <PostButton to="/billing/checkout" label={`Get the Agency plan, $${PRICE} a month`} kind="main" />
            )
          ) : (
            <p class="quiet">Payments are not switched on for this site yet.</p>
          )}
        </>
      )}

      <h2>Your details</h2>
      <p>{user.email}</p>
      <form method="post" action="/account">
        <Field
          label="Agency name"
          name="agency_name"
          max={80}
          value={user.agency_name}
          hint="Shown at the top of your reports."
          autocomplete="organization"
        />
        <button>Save</button>
      </form>

      <h2>Leave</h2>
      <PostButton to="/signout" label="Sign out" />
      <Confirm
        open="Delete my account"
        warning="This cancels your plan now, without a refund, and deletes your bots, reports and recordings. It can't be undone."
        to="/account/delete"
        label="Delete my account"
      />
    </section>
  </Layout>
);

export const Problem = ({ title, text, user }: { title: string; text: string; user?: User }) => (
  <Layout title={`${title} | CrashMyBot`} user={user} hidden>
    <section class="narrow">
      <h1>{title}</h1>
      <p>{text}</p>
      <p>
        <a href="/">Go to the start page</a>
      </p>
    </section>
  </Layout>
);
