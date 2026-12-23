import { readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { currentUser, requestLink, sameSiteForms, signedIn, signIn, signOut, type Env } from "./auth.ts";
import { cancelNow, checkoutUrl, handleWebhook, portalUrl } from "./billing.ts";
import { deleteRecordings } from "./cleanup.ts";
import { config, phoneReady } from "./config.ts";
import { db, type Bot, type Call, type Run, type User, type Verification } from "./db.ts";
import { phoneCallEnded, startRun } from "./engine/runner.ts";
import { newCode, newId, newToken } from "./ids.ts";
import { allow, DAY, UserError } from "./limits.ts";
import { usNumber } from "./phone/numbers.ts";
import { deleteRecording, fetchRecording, signedByTwilio } from "./phone/twilio.ts";
import { startVerification, verificationEnded } from "./phone/verify.ts";
import { allowance, isPro } from "./plan.ts";
import { buildReport } from "./reports.ts";
import * as pages from "./views/app.tsx";
import { Landing, Privacy, SamplePage, Terms } from "./views/marketing.tsx";

export const app = new Hono<Env>();

// ---- Every request -----------------------------------------------------------------------

app.use(async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  // Report links are secret, so other sites must not learn them.
  c.header("Referrer-Policy", "same-origin");
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com; frame-ancestors 'none'; base-uri 'none'",
  );
  if (config.production) c.header("Strict-Transport-Security", "max-age=31536000");
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "private, no-store");
});
app.use(bodyLimit({ maxSize: 300_000 }));
app.use(sameSiteForms);

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  if (error instanceof UserError) {
    return c.html(<pages.Problem title="That didn't work" text={error.message} user={currentUser(c)} />, 400);
  }
  // Leave out the secret part of sign-in and report links.
  console.error(`${c.req.method} ${c.req.path.replace(/^\/(signin|r)\/[^/]+/, "/$1/...")} failed:`, error);
  return c.html(<pages.Problem title="Something went wrong" text="It's on our side. Please try again in a minute." />, 500);
});
app.notFound((c) =>
  c.html(
    <pages.Problem title="Page not found" text="It may have been deleted, or the link was turned off." user={currentUser(c)} />,
    404,
  ),
);

// ---- Files and public pages --------------------------------------------------------------

const ASSETS: Record<string, string> = {
  "style.css": "text/css; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "mark.svg": "image/svg+xml",
  "archivo.woff2": "font/woff2",
};
const assets = new Map(
  Object.keys(ASSETS).map((name) => [name, new Uint8Array(readFileSync(new URL(`../public/${name}`, import.meta.url)))]),
);
app.get("/assets/:name", (c) => {
  const name = c.req.param("name");
  const body = assets.get(name);
  if (!body) return c.notFound();
  const maxAge = name.endsWith(".woff2") ? 31_536_000 : config.production ? 300 : 0;
  return c.body(body, 200, { "Content-Type": ASSETS[name]!, "Cache-Control": `public, max-age=${maxAge}` });
});

app.get("/healthz", (c) => c.text(db.one("SELECT 1") ? "ok" : "no database"));
app.get("/robots.txt", (c) => c.text("User-agent: *\nDisallow: /r/\n"));
app.get("/", (c) => c.html(<Landing user={currentUser(c)} />));
app.get("/sample", (c) => c.html(<SamplePage user={currentUser(c)} />));
app.get("/terms", (c) => c.html(<Terms user={currentUser(c)} />));
app.get("/privacy", (c) => c.html(<Privacy user={currentUser(c)} />));

// ---- Signing in --------------------------------------------------------------------------

async function form(c: Context): Promise<(name: string, max?: number) => string> {
  const body = await c.req.parseBody();
  return (name, max = 200) => {
    const value = body[name];
    return typeof value === "string" ? value.replace(/\r\n/g, "\n").trim().slice(0, max) : "";
  };
}

app.get("/signin", (c) => (currentUser(c) ? c.redirect("/bots") : c.html(<pages.SignIn />)));
app.post("/signin", async (c) => {
  const email = (await form(c))("email");
  try {
    return c.html(<pages.LinkSent email={await requestLink(c, email)} />);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return c.html(<pages.SignIn error={error.message} email={email} />, 400);
  }
});
app.get("/signin/:token", (c) => c.html(<pages.ConfirmSignIn token={c.req.param("token")} />));
app.post("/signin/:token", (c) =>
  signIn(c, c.req.param("token"))
    ? c.redirect("/bots", 303)
    : c.html(<pages.SignIn error="That link was already used or has run out. Ask for a new one." />, 400),
);
app.post("/signout", (c) => {
  signOut(c);
  return c.redirect("/", 303);
});

// ---- Bots --------------------------------------------------------------------------------

for (const path of ["/bots", "/bots/*", "/tests/*", "/account", "/account/*", "/billing/*"]) app.use(path, signedIn);

/** Only ever finds the signed-in person's own bot. */
function myBot(c: Context<Env>): Bot {
  const bot = db.one<Bot>("SELECT * FROM bots WHERE id = ? AND user_id = ?", c.req.param("id") ?? "", c.get("user").id);
  if (!bot) throw new HTTPException(404, { res: c.redirect("/bots") });
  return bot;
}
function myRun(c: Context<Env>): { run: Run; bot: Bot; calls: Call[] } {
  const run = db.one<Run>("SELECT * FROM runs WHERE id = ? AND user_id = ?", c.req.param("id") ?? "", c.get("user").id);
  if (!run) throw new HTTPException(404, { res: c.redirect("/bots") });
  return withParts(run);
}
const withParts = (run: Run) => ({
  run,
  bot: db.one<Bot>("SELECT * FROM bots WHERE id = ?", run.bot_id)!,
  calls: db.all<Call>("SELECT * FROM calls WHERE run_id = ? ORDER BY position", run.id),
});

app.get("/bots", (c) => {
  const user = c.get("user");
  const bots = db.all<pages.BotRow>(
    `SELECT bots.*, r.id AS last_run, r.status AS last_status, r.score AS last_score, r.created_at AS last_at
     FROM bots LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE bot_id = bots.id ORDER BY created_at DESC LIMIT 1)
     WHERE bots.user_id = ? ORDER BY bots.created_at DESC`,
    user.id,
  );
  return c.html(<pages.Bots user={user} bots={bots} left={allowance(user)} />);
});

async function readBot(c: Context<Env>): Promise<{ bot: pages.BotForm; error?: string }> {
  const get = await form(c);
  const bot = {
    name: get("name", 80),
    business: get("business", 1_000),
    facts: get("facts", 6_000),
    prompt: get("prompt", 30_000),
    greeting: get("greeting", 400),
  };
  return { bot, error: bot.name && bot.business ? undefined : "Add a name and what the business does." };
}

app.get("/bots/new", (c) => c.html(<pages.EditBot user={c.get("user")} />));
app.post("/bots/new", async (c) => {
  const user = c.get("user");
  const { bot, error } = await readBot(c);
  if (error) return c.html(<pages.EditBot user={user} bot={bot} error={error} />, 400);
  const id = newId();
  db.transaction(() => {
    const { n } = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM bots WHERE user_id = ?", user.id)!;
    const { bots } = allowance(user);
    if (n >= bots) throw new UserError(`Your plan has room for ${bots} ${bots === 1 ? "bot" : "bots"}.`);
    db.run(
      "INSERT INTO bots (id, user_id, name, business, facts, prompt, greeting, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      user.id,
      bot.name,
      bot.business,
      bot.facts,
      bot.prompt,
      bot.greeting,
      Date.now(),
    );
  });
  return c.redirect(`/bots/${id}`, 303);
});

function botPage(c: Context<Env>, error?: string) {
  const bot = myBot(c);
  const user = c.get("user");
  const runs = db.all<Run>("SELECT * FROM runs WHERE bot_id = ? ORDER BY created_at DESC LIMIT 50", bot.id);
  const check = db.one<Verification>(
    "SELECT * FROM verifications WHERE bot_id = ? AND phone = ? AND code = ? ORDER BY created_at DESC LIMIT 1",
    bot.id,
    bot.phone,
    bot.phone_code,
  );
  return c.html(
    <pages.BotPage user={user} bot={bot} runs={runs} left={allowance(user)} check={check} error={error} />,
    error ? 400 : 200,
  );
}
/** Shows a message on the bot's page when something the person did can't be done. */
async function orExplain(c: Context<Env>, work: () => Response | Promise<Response>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof UserError) return botPage(c, error.message);
    throw error;
  }
}

app.get("/bots/:id", (c) => botPage(c));
app.get("/bots/:id/edit", (c) => {
  const bot = myBot(c);
  return c.html(<pages.EditBot user={c.get("user")} bot={bot} id={bot.id} />);
});
app.post("/bots/:id/edit", async (c) => {
  const { id } = myBot(c);
  const { bot, error } = await readBot(c);
  if (error) return c.html(<pages.EditBot user={c.get("user")} bot={bot} id={id} error={error} />, 400);
  db.run(
    "UPDATE bots SET name = ?, business = ?, facts = ?, prompt = ?, greeting = ? WHERE id = ?",
    bot.name,
    bot.business,
    bot.facts,
    bot.prompt,
    bot.greeting,
    id,
  );
  return c.redirect(`/bots/${id}`, 303);
});

const noTestRunning = (botId: string) => {
  if (db.one("SELECT 1 FROM runs WHERE bot_id = ? AND status = 'running'", botId)) {
    throw new UserError("Wait for the running test to finish first.");
  }
};

app.post("/bots/:id/delete", (c) =>
  orExplain(c, async () => {
    const bot = myBot(c);
    noTestRunning(bot.id);
    await deleteRecordings("bot_id", bot.id);
    db.run("DELETE FROM bots WHERE id = ?", bot.id);
    return c.redirect("/bots", 303);
  }),
);

app.post("/bots/:id/phone", (c) =>
  orExplain(c, async () => {
    const bot = myBot(c);
    const get = await form(c);
    const phone = usNumber(get("phone"));
    if (!phone) throw new UserError("Enter a US or Canadian phone number. We don't call premium, Alaskan or Caribbean numbers.");
    if (get("consent") !== "yes") throw new UserError("Tick the box to confirm you may have this number tested.");
    noTestRunning(bot.id);
    db.run(
      "UPDATE bots SET phone = ?, phone_code = ?, phone_verified_at = NULL, consent_at = ? WHERE id = ?",
      phone,
      newCode(),
      Date.now(),
      bot.id,
    );
    return c.redirect(`/bots/${bot.id}`, 303);
  }),
);

app.post("/bots/:id/verify", (c) =>
  orExplain(c, async () => {
    const bot = myBot(c);
    if (!phoneReady()) throw new UserError("Phone tests are not switched on for this site yet.");
    if (!isPro(c.get("user"))) throw new UserError("Phone tests are part of the paid plan.");
    await startVerification(bot, c.get("user"));
    return c.redirect(`/bots/${bot.id}`, 303);
  }),
);

for (const [path, mode] of [
  ["typed", "typed"],
  ["call", "phone"],
] as const) {
  app.post(`/bots/:id/${path}`, (c) =>
    orExplain(c, () => {
      const bot = myBot(c);
      const user = c.get("user");
      // Failed tests are free, so this keeps a bot that always fails from running all day.
      if (!allow(`start:${user.id}`, 10, DAY)) throw new UserError("You have started 10 tests today. Please carry on tomorrow.");
      return c.redirect(`/tests/${startRun(user, bot, mode)}`, 303);
    }),
  );
}

// ---- Tests and reports -------------------------------------------------------------------

app.get("/tests/:id", (c) => {
  const { run, bot, calls } = myRun(c);
  const report = buildReport(run, bot, calls, `/tests/${run.id}`);
  return c.html(<pages.RunPage user={c.get("user")} bot={bot} run={run} calls={calls} report={report} />);
});
app.post("/tests/:id/share", (c) => {
  const { run } = myRun(c);
  db.run("UPDATE runs SET share_token = COALESCE(share_token, ?) WHERE id = ? AND status = 'done'", newToken(), run.id);
  return c.redirect(`/tests/${run.id}`, 303);
});
app.post("/tests/:id/unshare", (c) => {
  const { run } = myRun(c);
  db.run("UPDATE runs SET share_token = NULL WHERE id = ?", run.id);
  return c.redirect(`/tests/${run.id}`, 303);
});
app.post("/tests/:id/delete", async (c) => {
  const { run, bot } = myRun(c);
  if (run.status === "running") throw new UserError("Wait for the test to finish first.");
  await deleteRecordings("run_id", run.id);
  db.run("DELETE FROM runs WHERE id = ?", run.id);
  return c.redirect(`/bots/${bot.id}`, 303);
});

async function playRecording(c: Context, call: Call | undefined) {
  if (!call?.recording_sid) return c.notFound();
  const audio = await fetchRecording(call.recording_sid, c.req.header("range"));
  if (!audio.ok || !audio.body) return c.notFound();
  const headers: Record<string, string> = { "Content-Type": "audio/mpeg" };
  for (const name of ["content-length", "content-range", "accept-ranges"]) {
    const value = audio.headers.get(name);
    if (value) headers[name] = value;
  }
  return new Response(audio.body, { status: audio.status, headers });
}
app.get("/tests/:id/audio/:call", (c) =>
  playRecording(
    c,
    myRun(c).calls.find((call) => call.id === c.req.param("call")),
  ),
);

function sharedRun(c: Context) {
  const run = db.one<Run>("SELECT * FROM runs WHERE share_token = ? AND status = 'done'", c.req.param("token") ?? "");
  return run && withParts(run);
}
app.get("/r/:token", (c) => {
  const found = sharedRun(c);
  if (!found) return c.notFound();
  const { run, bot, calls } = found;
  c.header("X-Robots-Tag", "noindex");
  return c.html(<pages.SharedReport report={buildReport(run, bot, calls, `/r/${run.share_token}`)} />);
});
app.get("/r/:token/audio/:call", (c) =>
  playRecording(
    c,
    sharedRun(c)?.calls.find((call) => call.id === c.req.param("call")),
  ),
);

// ---- Account and payments ----------------------------------------------------------------

const accountPage = (c: Context<Env>, error?: string) => {
  const user = c.get("user");
  return c.html(
    <pages.Account user={user} left={allowance(user)} paid={c.req.query("paid") === "1"} error={error} />,
    error ? 400 : 200,
  );
};
app.get("/account", (c) => accountPage(c));
app.post("/account", async (c) => {
  db.run("UPDATE users SET agency_name = ? WHERE id = ?", (await form(c))("agency_name", 80), c.get("user").id);
  return c.redirect("/account", 303);
});
app.post("/account/delete", async (c) => {
  const user = c.get("user");
  if (db.one("SELECT 1 FROM runs WHERE user_id = ? AND status = 'running'", user.id)) {
    return accountPage(c, "Wait for the running test to finish first.");
  }
  await cancelNow(user);
  await deleteRecordings("user_id", user.id);
  db.run("DELETE FROM users WHERE id = ?", user.id);
  signOut(c);
  return c.redirect("/", 303);
});
for (const [path, address] of [
  ["checkout", checkoutUrl],
  ["portal", portalUrl],
] as const) {
  app.post(`/billing/${path}`, async (c) => {
    try {
      return c.redirect(await address(c.get("user") as User), 303);
    } catch (error) {
      if (error instanceof UserError) return accountPage(c, error.message);
      throw error;
    }
  });
}
app.post("/stripe/webhook", async (c) => {
  try {
    await handleWebhook(await c.req.text(), c.req.header("stripe-signature") ?? "");
  } catch (error) {
    console.error("Stripe message refused:", error instanceof Error ? error.message : error);
    return c.text("refused", 400);
  }
  return c.text("ok");
});

// ---- Messages from Twilio ----------------------------------------------------------------

async function fromTwilio(c: Context): Promise<Record<string, string>> {
  const params = Object.fromEntries(new URLSearchParams(await c.req.text()));
  const { pathname, search } = new URL(c.req.url);
  if (!phoneReady() || !signedByTwilio(c.req.header("x-twilio-signature"), pathname + search, params)) {
    throw new HTTPException(403, { message: "bad signature" });
  }
  return params;
}
app.post("/twilio/status/:kind/:id", async (c) => {
  const { CallStatus = "" } = await fromTwilio(c);
  if (c.req.param("kind") === "verify") verificationEnded(c.req.param("id"));
  else phoneCallEnded(c.req.param("id"), CallStatus);
  return c.body(null, 204);
});
app.post("/twilio/recording/:id", async (c) => {
  const { RecordingSid } = await fromTwilio(c);
  if (RecordingSid && !db.run("UPDATE calls SET recording_sid = ? WHERE id = ?", RecordingSid, c.req.param("id"))) {
    // The test was deleted before its recording arrived.
    await deleteRecording(RecordingSid);
  }
  return c.body(null, 204);
});
