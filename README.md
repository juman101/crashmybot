# CrashMyBot

Ten difficult AI customers phone an agency's AI receptionist and try to break it. The agency gets recordings, a score,
the wording to fix, and a report to show its client.

**Only test bots you run, or whose owner has agreed.** Automated AI calls and call recording are regulated in many places.
The ownership check is there for that reason, so please don't remove it.

> **Status:** early. The automated tests use stand-ins for Claude, Twilio and Stripe. It has not yet been proven with real
> phone calls.

## Look around in one minute

```bash
npm install
cp .env.example .env     # DEMO_MODE=1 is already set
npm run dev              # http://localhost:4310
```

Sign-in links are printed in the terminal. In demo mode the conversations and results are canned, and every page says so.

## Run real typed tests

Set `DEMO_MODE=0` in `.env`, then sign in to Claude:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

Claude Opus 5.6 needs 30-day data retention on your Claude account. If Claude declines a request on policy grounds, the
request is rerun on another Claude model (`FALLBACK` in `src/engine/claude.ts`).

After a few tests, run `npm run costs` to see what each one cost you.

## Go live

1. **Domain.** Point it at your host and set `PUBLIC_URL=https://your-domain`.
2. **Claude.** Set `ANTHROPIC_API_KEY`, and a monthly spending limit in the Claude Console.
3. **Email (Resend).** Verify your domain, then set `RESEND_API_KEY` and `EMAIL_FROM`.
4. **Phone (Twilio).** Upgrade from the trial, buy one US voice number, and turn on Conversation Relay by accepting its
   AI terms in the console. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (the primary one) and `TWILIO_FROM_NUMBER`.
   Nothing else needs configuring: each call carries its own addresses. Add a spending alert.
5. **Payments (Stripe).** Create a $49 monthly price. Add a webhook to `https://your-domain/stripe/webhook` for
   `checkout.session.completed`, `invoice.paid` and `customer.subscription.*`. Turn on the customer portal, with
   cancelling allowed. Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_ID`.
6. **Legal.** Have a lawyer check `Terms` and `Privacy` in `src/views/marketing.tsx`. Automated AI calls and call recording
   are regulated in the US and Canada.
7. **Deploy.** Any host that runs one container with a disk works. For Fly.io, `fly.toml` is ready:

   ```bash
   fly launch --no-deploy --copy-config
   fly volumes create data --size 1
   fly secrets set PUBLIC_URL=... SUPPORT_EMAIL=... ANTHROPIC_API_KEY=... RESEND_API_KEY=... EMAIL_FROM=... \
     TWILIO_ACCOUNT_SID=... TWILIO_AUTH_TOKEN=... TWILIO_FROM_NUMBER=... \
     STRIPE_SECRET_KEY=... STRIPE_WEBHOOK_SECRET=... STRIPE_PRICE_ID=...
   fly deploy --ha=false
   ```

   In production the server refuses to start while a needed setting is missing, and says which. Phone tests and payments
   stay off until their settings are there.
8. **First real call.** Test a bot of your own on a number of your own before you invite anyone.

Run exactly one copy of the server. The database is one SQLite file in `DATA_DIR`, and live calls are held in memory.
Back that folder up. A restart during a test repeats the calls that were cut off.

## How it works

| Where | What |
| --- | --- |
| `src/engine/personas.ts` | The ten callers and what each call is checked for. Start here to change the product. |
| `src/engine/claude.ts` | Every prompt, and the only code that talks to Claude |
| `src/engine/score.ts` | Checks quotes against the transcript and works out scores |
| `src/engine/runner.ts` | Plan limits, the queue, retries, finishing a report |
| `src/phone/` | Twilio: live callers, the ownership check, recordings |
| `src/plan.ts` | Price and monthly limits |
| `src/app.tsx`, `src/views/` | Routes and pages |

`npm run check` runs the type check and all tests. The tests need no accounts and call nobody.

## License

Copyright (C) 2026 juman101. Licensed under the [GNU AGPL v3](LICENSE): you may use, change and share this code, but if you
run a changed version as a service, you must offer its users your source code. The Archivo font in `public/` has
[its own license](public/archivo-LICENSE.txt).
