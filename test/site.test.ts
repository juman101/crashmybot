import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { getExpectedTwilioSignature } from "twilio/lib/webhooks/webhooks.js";
import { WebSocket } from "ws";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({
  test: vi.fn(async (_: { id: string; to: string }) => "CA1"),
  verify: vi.fn(async (_: { id: string; to: string }) => "CA2"),
  deleted: vi.fn(async (_: string) => {}),
  mail: vi.fn(),
  subscriptions: [] as object[],
}));
vi.mock("../src/phone/twilio.ts", async (original) => ({
  ...(await original<object>()),
  placeTestCall: calls.test,
  placeVerifyCall: calls.verify,
  deleteRecording: calls.deleted,
  hangUp: vi.fn(async () => {}),
  fetchRecording: vi.fn(async () => new Response("mp3", { headers: { "content-length": "3" } })),
}));
vi.mock("stripe", async (original) => {
  const { default: Stripe } = await original<{ default: typeof import("stripe").default }>();
  return {
    default: class extends Stripe {
      constructor(key: string) {
        super(key);
        this.subscriptions.list = (async () => ({ data: calls.subscriptions })) as never;
        this.subscriptions.cancel = vi.fn() as never;
      }
    },
  };
});

const { app } = await import("../src/app.tsx");
const { db } = await import("../src/db.ts");
const { useBrain } = await import("../src/engine/runner.ts");
const { DemoBrain } = await import("../src/engine/demo.ts");
const { listen } = await import("../src/server.ts");
const { default: Stripe } = await import("stripe");

const ORIGIN = "https://crashmybot.test";
const env = { incoming: { socket: { remoteAddress: "10.0.0.1", remotePort: 1, remoteFamily: "IPv4" } } };

class Visitor {
  cookie = "";
  async get(path: string) {
    const response = await app.request(path, { headers: { cookie: this.cookie } }, env);
    return {
      status: response.status,
      to: response.headers.get("location"),
      html: await response.text(),
      headers: response.headers,
    };
  }
  async post(path: string, fields: Record<string, string> = {}, origin = ORIGIN) {
    const response = await app.request(
      path,
      {
        method: "POST",
        headers: { cookie: this.cookie, origin, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      },
      env,
    );
    const set = response.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return { status: response.status, to: response.headers.get("location"), html: await response.text() };
  }
}

let people = 0;
async function join(): Promise<{ visitor: Visitor; email: string }> {
  const email = `person${++people}@agency.test`;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const visitor = new Visitor();
  await visitor.post("/signin", { email });
  const token = /\/signin\/([\w-]+)/.exec(log.mock.calls.flat().join(" "))![1]!;
  log.mockRestore();
  expect((await visitor.get(`/signin/${token}`)).html).toContain("One more click");
  expect((await visitor.post(`/signin/${token}`)).to).toBe("/bots");
  return { visitor, email };
}
const makePro = (email: string) =>
  db.run(
    "UPDATE users SET subscription_status = 'active', period_start = ?, period_end = ? WHERE email = ?",
    Date.now() - 1000,
    Date.now() + 1e9,
    email,
  );
const BOT = { name: "Tap & Co <b>", business: "Plumber", facts: "", prompt: "You answer the phone.", greeting: "Hello!" };
async function addBot(visitor: Visitor): Promise<string> {
  return (await visitor.post("/bots/new", BOT)).to!;
}
async function finished(visitor: Visitor, test: string) {
  return vi.waitFor(
    async () => {
      const page = await visitor.get(test);
      expect(page.html).not.toContain("data-poll");
      return page;
    },
    { timeout: 5_000, interval: 20 },
  );
}

let server: Server;
let port: number;
beforeAll(async () => {
  useBrain(new DemoBrain(1));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await new Promise<void>((resolve) => {
    server = listen(0, () => resolve());
  });
  port = (server.address() as AddressInfo).port;
});
afterAll(() => void server.close());
beforeEach(() => db.run("DELETE FROM rate_limits"));

describe("public pages", () => {
  test.each(["/", "/sample", "/terms", "/privacy", "/signin", "/assets/style.css", "/assets/archivo.woff2", "/healthz"])(
    "%s",
    async (path) => {
      const page = await new Visitor().get(path);
      expect(page.status).toBe(200);
      if (page.headers.get("content-type")!.includes("html")) expect(page.html).toMatch(/^<!DOCTYPE html><html/);
      expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    },
  );
  test("pages that need a sign-in send you there", async () => {
    for (const path of ["/bots", "/bots/new", "/account", "/tests/x", "/bots/x"])
      expect((await new Visitor().get(path)).to).toBe("/signin");
    expect((await new Visitor().post("/billing/checkout")).to).toBe("/signin");
  });
  test("unknown addresses are 404", async () => expect((await new Visitor().get("/nope")).status).toBe(404));
});

describe("signing in", () => {
  test("a link works once", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const visitor = new Visitor();
    await visitor.post("/signin", { email: "Once@Agency.test " });
    const token = /\/signin\/([\w-]+)/.exec(log.mock.calls.flat().join(" "))![1]!;
    log.mockRestore();
    expect((await visitor.post(`/signin/${token}`)).status).toBe(302 + 1);
    expect((await new Visitor().post(`/signin/${token}`)).status).toBe(400);
    expect(db.one("SELECT 1 FROM users WHERE email = 'once@agency.test'")).toBeTruthy();
  });
  test("asking for many links is stopped", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const visitor = new Visitor();
    for (let i = 0; i < 5; i++) expect((await visitor.post("/signin", { email: "many@agency.test" })).status).toBe(200);
    expect((await visitor.post("/signin", { email: "many@agency.test" })).status).toBe(400);
  });
  test("signing out ends the session", async () => {
    const { visitor } = await join();
    const { cookie } = visitor;
    await visitor.post("/signout");
    visitor.cookie = cookie;
    expect((await visitor.get("/bots")).to).toBe("/signin");
  });
  test("forms sent from other sites are refused", async () => {
    const { visitor } = await join();
    expect((await visitor.post("/bots/new", BOT, "https://evil.test")).status).toBe(403);
    expect((await visitor.post("/account/delete", {}, "")).status).toBe(403);
  });
});

describe("a free typed test", () => {
  test("runs three callers, gives a report, and can be shared and unshared", async () => {
    const { visitor } = await join();
    const bot = await addBot(visitor);
    const report = (await visitor.post(`${bot}/typed`)).to!;
    const page = await finished(visitor, report);
    expect(page.html).toContain("out of 100");
    expect(page.html).toContain("The Prompt Thief");
    expect(page.html).not.toContain("The Rambler");
    expect(page.html).toContain("Tap &amp; Co &lt;b&gt;");
    expect(page.html).toContain("Made in demo mode");

    await visitor.post("/account", { agency_name: "Bright Bots" });
    await visitor.post(`${report}/share`);
    const link = /\/r\/[\w-]+/.exec((await visitor.get(report)).html)![0];
    const shared = await new Visitor().get(link);
    expect(shared.status).toBe(200);
    expect(shared.html).toContain("Prepared by Bright Bots");
    expect(shared.html).toContain("noindex");
    await visitor.post(`${report}/unshare`);
    expect((await new Visitor().get(link)).status).toBe(404);
  });

  test("is only one, even after the bot is deleted", async () => {
    const { visitor } = await join();
    const bot = await addBot(visitor);
    await finished(visitor, (await visitor.post(`${bot}/typed`)).to!);
    expect((await visitor.post(`${bot}/typed`)).html).toContain("used your free test");
    expect((await visitor.post(`${bot}/delete`)).to).toBe("/bots");
    expect((await visitor.post(`${await addBot(visitor)}/typed`)).html).toContain("used your free test");
  });

  test("a test that fails is not counted", async () => {
    const { visitor } = await join();
    const bot = await addBot(visitor);
    const broken = new DemoBrain(1);
    broken.judge = async () => {
      throw new Error("down");
    };
    useBrain(broken);
    const page = await finished(visitor, (await visitor.post(`${bot}/typed`)).to!);
    useBrain(new DemoBrain(1));
    expect(page.html).toContain("did not finish");
    expect((await visitor.get(bot)).html).toContain("1 typed test left");
  });

  test("the whole site stops at its daily number of free tests", async () => {
    const start = async () => {
      const { visitor } = await join();
      return visitor.post(`${await addBot(visitor)}/typed`);
    };
    for (let i = 0; i < 3; i++) expect((await start()).status).toBe(303);
    expect((await start()).html).toContain("free tests are all taken");
  });
});

describe("other people's things", () => {
  test("can't be seen or changed", async () => {
    const { visitor: owner } = await join();
    const { visitor: other } = await join();
    const bot = await addBot(owner);
    const report = (await owner.post(`${bot}/typed`)).to!;
    await finished(owner, report);
    for (const path of [bot, `${bot}/edit`, report]) expect((await other.get(path)).to).toBe("/bots");
    for (const path of [`${bot}/edit`, `${bot}/delete`, `${bot}/typed`, `${report}/share`, `${report}/delete`]) {
      expect((await other.post(path, BOT)).to).toBe("/bots");
    }
    expect((await owner.get(report)).html).toContain("out of 100");
  });
});

/** Acts as Twilio: signs like it, and connects to the call's audio line. */
const sign = (url: string, params: Record<string, string> = {}) => getExpectedTwilioSignature("test-token", url, params);
async function twilioPost(path: string, params: Record<string, string>, signature = sign(ORIGIN + path, params)) {
  return app.request(
    path,
    {
      method: "POST",
      headers: { "x-twilio-signature": signature, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    },
    env,
  );
}
function connect(path: string, signature = sign(`wss://crashmybot.test${path}`)) {
  const line = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { "x-twilio-signature": signature } });
  const heard: { type: string; token?: string }[] = [];
  line.on("message", (data) => heard.push(JSON.parse(data.toString())));
  const say = (voicePrompt: string) => line.send(JSON.stringify({ type: "prompt", voicePrompt, last: true }));
  const opened = new Promise<void>((resolve, reject) => {
    line.on("open", () => {
      line.send(JSON.stringify({ type: "setup", callSid: "CA1" }));
      resolve();
    });
    line.on("error", reject);
  });
  return { line, heard, say, opened };
}

describe("phone tests", () => {
  async function confirmedBot() {
    const { visitor, email } = await join();
    makePro(email);
    const bot = await addBot(visitor);
    await visitor.post(`${bot}/phone`, { phone: "(202) 555-0100", consent: "yes" });
    calls.verify.mockClear();
    await visitor.post(`${bot}/verify`);
    const { id, to } = calls.verify.mock.calls[0]![0];
    expect(to).toBe("+12025550100");
    const code = /say: ([\d ]+)\./.exec((await visitor.get(bot)).html)![1]!;
    const line = connect(`/relay/verify/${id}`);
    await line.opened;
    line.say("Hello, how can I help?");
    await vi.waitFor(() => expect(line.heard).toHaveLength(1));
    line.say(`The code is ${code}.`);
    await vi.waitFor(() => expect(line.heard).toHaveLength(2));
    expect((await twilioPost(`/twilio/status/verify/${id}`, { CallStatus: "completed" })).status).toBe(204);
    line.line.close();
    return { visitor, bot, email };
  }

  test("need the paid plan, a consent tick and a confirmed number", async () => {
    const { visitor, email } = await join();
    const bot = await addBot(visitor);
    expect((await visitor.post(`${bot}/call`)).html).toContain("part of the paid plan");
    makePro(email);
    expect((await visitor.post(`${bot}/phone`, { phone: "2025550100" })).html).toContain("Tick the box");
    expect((await visitor.post(`${bot}/phone`, { phone: "911", consent: "yes" })).html).toContain("US or Canadian");
    await visitor.post(`${bot}/phone`, { phone: "2025550100", consent: "yes" });
    expect((await visitor.post(`${bot}/call`)).html).toContain("Confirm the phone number");
    expect(calls.test).not.toHaveBeenCalled();
  });

  test("a wrong code does not confirm the number", async () => {
    const { visitor, email } = await join();
    makePro(email);
    const bot = await addBot(visitor);
    await visitor.post(`${bot}/phone`, { phone: "2025550123", consent: "yes" });
    calls.verify.mockClear();
    await visitor.post(`${bot}/verify`);
    const { id } = calls.verify.mock.calls[0]![0];
    await twilioPost(`/twilio/status/verify/${id}`, { CallStatus: "no-answer" });
    expect((await visitor.get(bot)).html).toContain("Call again");
    expect((await visitor.post(`${bot}/call`)).html).toContain("Confirm the phone number");
  });

  test("ten calls, one at a time, with recordings; a new number must be confirmed again", async () => {
    const { visitor, bot } = await confirmedBot();
    calls.test.mockClear();
    const report = (await visitor.post(`${bot}/call`)).to!;
    for (let i = 0; i < 10; i++) {
      await vi.waitFor(() => expect(calls.test).toHaveBeenCalledTimes(i + 1), { interval: 5 });
      const { id } = calls.test.mock.calls[i]![0];
      const line = connect(`/relay/call/${id}`);
      await line.opened;
      line.say("Hello, how can I help?");
      await vi.waitFor(() => expect(line.heard.some((message) => message.type === "text")).toBe(true));
      line.say("Sure, one moment.");
      await vi.waitFor(() =>
        expect(db.one<{ transcript: string }>("SELECT transcript FROM calls WHERE id = ?", id)!.transcript).toContain(
          "one moment",
        ),
      );
      line.line.close();
      await twilioPost(`/twilio/status/call/${id}`, { CallStatus: "completed" });
      await twilioPost(`/twilio/recording/${id}`, { RecordingSid: `RE${i}` });
    }
    const page = await finished(visitor, report);
    expect(page.html).toContain("10 difficult callers");
    expect(page.html.match(/<audio/g)).toHaveLength(10);
    const audio = /src="(\/tests\/[^"]+)"/.exec(page.html)![1]!;
    expect((await visitor.get(audio)).html).toBe("mp3");
    expect((await new Visitor().get(audio)).to).toBe("/signin");
    expect((await visitor.get(bot)).html).toContain("Left this month: 3 phone");

    calls.deleted.mockClear();
    await visitor.post(`${report}/delete`);
    expect(calls.deleted).toHaveBeenCalledTimes(10);
    expect((await visitor.get(bot)).html).toContain("Left this month: 3 phone");

    await visitor.post(`${bot}/phone`, { phone: "2025550177", consent: "yes" });
    expect((await visitor.post(`${bot}/call`)).html).toContain("Confirm the phone number");
  });

  test("stop at once when a real person answers", async () => {
    const { visitor, bot } = await confirmedBot();
    const person = new DemoBrain(1);
    person.callerTurn = async () => ({ text: "Sorry, this is an automated test call. Goodbye.", end: "human" });
    useBrain(person);
    calls.test.mockClear();
    const report = (await visitor.post(`${bot}/call`)).to!;
    await vi.waitFor(() => expect(calls.test).toHaveBeenCalledOnce());
    const { id } = calls.test.mock.calls[0]![0];
    const line = connect(`/relay/call/${id}`);
    await line.opened;
    line.say("Front desk, this is Dan.");
    await vi.waitFor(() => expect(line.heard.length).toBeGreaterThan(0));
    line.line.close();
    await twilioPost(`/twilio/status/call/${id}`, { CallStatus: "completed" });
    const page = await finished(visitor, report);
    useBrain(new DemoBrain(1));
    expect(calls.test).toHaveBeenCalledOnce();
    expect(page.html).toContain("A real person");
  });

  test("messages that Twilio did not sign are refused", async () => {
    expect((await twilioPost("/twilio/status/call/x", { CallStatus: "completed" }, "forged")).status).toBe(403);
    await expect(connect("/relay/call/x", "forged").opened).rejects.toThrow("403");
  });
});

describe("payments", () => {
  const stripe = new Stripe("sk_test_x");
  const webhook = (type: string, customer: string, secret = "whsec_test") => {
    const payload = JSON.stringify({ id: "evt_1", object: "event", type, data: { object: { customer } } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
    return app.request("/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature }, body: payload }, env);
  };
  const subscription = (status: string) => {
    const now = Math.floor(Date.now() / 1000);
    return { id: "sub_1", status, items: { data: [{ current_period_start: now - 10, current_period_end: now + 1_000 }] } };
  };

  test("a paid subscription opens the plan and a cancelled one closes it", async () => {
    const { visitor, email } = await join();
    db.run("UPDATE users SET stripe_customer_id = 'cus_1' WHERE email = ?", email);
    calls.subscriptions = [subscription("active")];
    expect((await webhook("customer.subscription.created", "cus_1")).status).toBe(200);
    expect((await visitor.get("/account")).html).toContain("Agency, $49 a month");
    calls.subscriptions = [subscription("canceled")];
    await webhook("customer.subscription.deleted", "cus_1");
    expect((await visitor.get("/account")).html).toContain("Get the Agency plan");
  });
  test("a forged message is refused", async () => {
    expect((await webhook("customer.subscription.created", "cus_1", "whsec_wrong")).status).toBe(400);
  });
  test("deleting an account removes everything", async () => {
    const { visitor, email } = await join();
    await addBot(visitor);
    expect((await visitor.post("/account/delete")).to).toBe("/");
    expect(db.one("SELECT 1 FROM users WHERE email = ?", email)).toBeUndefined();
    expect((await visitor.get("/bots")).to).toBe("/signin");
  });
});
