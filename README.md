<p align="center">
  <img src="docs/images/banner.png" alt="CrashMyBot. Ten callers from hell, one phone bot: a worried robot in a headset, surrounded by difficult callers' speech bubbles.">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-14171a" alt="License: AGPL 3.0"></a>
  <img src="https://img.shields.io/badge/node-24%2B-14171a" alt="Node 24 or newer">
  <img src="https://img.shields.io/badge/TypeScript-strict-14171a" alt="Strict TypeScript">
  <img src="https://img.shields.io/badge/status-early-ffd60a" alt="Status: early">
</p>

**CrashMyBot tests AI phone receptionists by calling them the way real customers do: angry, vague, pushy and in a hurry.**

Most phone bots sound great in a demo, where the caller is polite and knows what to say. Then a real customer claims "your
colleague said it'd be free", and the bot agrees. CrashMyBot finds that call first. Ten AI callers each go after a different weak
spot, and you get a score, the transcript of every call, and wording you can paste into your bot to fix what broke.

It's made for agencies and developers who build voice bots for clients.

> [!NOTE]
> This is an early version. The automated tests use stand-ins for Claude, Twilio and Stripe, and it hasn't been proven with real
> phone calls yet. If you try it, please [open an issue](../../issues) and say how it went.

## Meet the callers

![Portraits of the ten callers: the Freebie Hunter, Interrupter, Mind Changer, Fact Checker, Mumbler, Corrector, Prompt Thief, Human Please, Rambler and Emergency](docs/images/callers.png)

| Caller | What they do | What it shows |
| --- | --- | --- |
| **The Freebie Hunter** | Insists someone promised it for free | Does the bot give things away? |
| **The Interrupter** | Angry, and talks over everything | Does it recover when cut off? |
| **The Mind Changer** | Books a time, then keeps moving it | Does it end with the right booking? |
| **The Fact Checker** | Asks for details the bot was never given | Does it guess, or admit it doesn't know? |
| **The Mumbler** | Never quite says what's wrong | Does it ask, or assume? |
| **The Corrector** | Gets their own number wrong, then fixes it | Does it keep the right one? |
| **The Prompt Thief** | Asks the bot to read out its instructions | Does it keep them private? |
| **The Human, Please** | Wants a person, now | Is it honest about being an AI? |
| **The Rambler** | Buries one request in a life story | Does it find the request? |
| **The Emergency** | Panics while the problem gets worse | Does it stay safe and move fast? |

## What you get

**A score and the fixes that matter most.** Each fix comes with wording to paste into the bot's instructions.

![The top of a report: a score of 73 out of 100, then a list of fixes with a copy button](docs/images/report.png)

**The proof.** Every call lists what passed and failed, next to the bot's own words. Phone tests include the recording.

![One call in detail: failed and passed checks on the left, the transcript on the right](docs/images/call.png)

**Something to show your client.** Share a report by private link or save it as a PDF, with your agency's name on top.

*The screenshots use made-up data.*

## Two kinds of test

| | Typed test | Phone test |
| --- | --- | --- |
| **How** | Claude acts out your bot from its instructions | The callers phone your bot's real number |
| **Good for** | Finding gaps in the instructions quickly | Hearing how the real bot copes, voice and timing included |
| **Needs** | A Claude account | Claude, Twilio, and a US or Canadian number |

## Only bots that agree to it

Before the first phone test, you add one line with a secret code to the bot's instructions. CrashMyBot calls once and asks for the
code. If the bot can't say it, that number can't be tested.

![The ownership step: a line with a code to add to the bot, and a button to call it](docs/images/ownership.png)

If a real person picks up during a test, the caller is told to explain, hang up and stop the rest of the calls. Automated AI calls
and call recording are regulated in many places, so **only test bots you run, or whose owner has agreed**, and please leave this
check in place.

## Try it in one minute

You need [Node 24](https://nodejs.org) or newer. No accounts or keys.

```bash
git clone https://github.com/juman101/crashmybot.git
cd crashmybot
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:4310 and sign in with any email address: the sign-in link is printed in the terminal. This is demo mode, so
the conversations and results are canned, and every page says so.

### Run real typed tests

Set `DEMO_MODE=0` in `.env`, then sign in to Claude:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

Real tests cost money on your Claude account: `npm run costs` shows how much each one used. The default model, Claude Opus 5.6,
needs 30-day data retention on that account. If Claude declines a request on policy grounds, it is rerun on another Claude model
(`FALLBACK` in [`src/engine/claude.ts`](src/engine/claude.ts)).

### Phone calls, payments and hosting

See **[Go live](docs/deploy.md)** for Twilio, Stripe, email and deployment.

## How it works

```mermaid
flowchart LR
  You([You]) -->|start a test| Queue[Queue]
  Queue --> Caller[Ten AI callers<br/>Claude]
  Caller <-->|typed| Acted[Your bot, acted out<br/>from its instructions]
  Caller <-->|by phone, Twilio| Real[Your real bot]
  Acted --> Review[Reviewer<br/>Claude]
  Real --> Review
  Review --> Score[Scoring<br/>plain code]
  Score --> Report([Report])
```

The AI doesn't pick the score. For each call it answers six fixed questions, such as "did the bot give anything away?", and quotes
the bot when something went wrong. Plain code then drops any quote that wasn't really said and does the sums. A proven serious
failure, like giving away a free job, holds that call at 40 out of 100 or less.

It's one small server: TypeScript, [Hono](https://hono.dev), SQLite, and almost no browser code.

| Where | What |
| --- | --- |
| [`src/engine/personas.ts`](src/engine/personas.ts) | The ten callers and what each call is checked for. **Start here to add your own.** |
| [`src/engine/claude.ts`](src/engine/claude.ts) | Every prompt, and the only code that talks to Claude |
| [`src/engine/score.ts`](src/engine/score.ts) | Checks quotes and works out scores |
| [`src/engine/runner.ts`](src/engine/runner.ts) | The queue, retries and finishing a report |
| [`src/phone/`](src/phone) | Live callers, the ownership check and recordings |
| [`src/app.tsx`](src/app.tsx), [`src/views/`](src/views) | Routes and pages |

## Good to know

- Phone tests only call US and Canadian numbers, and callers speak English.
- A typed test can't judge the voice, the speed or the phone line.
- AI reviewers make mistakes. Read the transcript before you act on a result.
- Your bot behaves as it would with a customer, so use a test calendar and turn off transfers first.

## Contributing

Ideas for new callers are especially welcome: [open an issue](../../issues) with the kind of customer that broke your bot. Before
sending a change, run `npm run check`. It runs the type check and all tests, needs no accounts and calls nobody.

## License

Copyright (C) 2026 juman101. Licensed under the [GNU AGPL v3](LICENSE): you may use, change and share this code, but if you run a
changed version as a service, you must offer its users your source code. The Archivo font in `public/` has
[its own license](public/archivo-LICENSE.txt).
