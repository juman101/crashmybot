# Go live

1. **Domain.** Point it at your host and set `PUBLIC_URL=https://your-domain`.
2. **Claude.** Set `ANTHROPIC_API_KEY`, and a monthly spending limit in the Claude Console.
3. **Email (Resend).** Verify your domain, then set `RESEND_API_KEY` and `EMAIL_FROM`.
4. **Phone (Twilio).** Upgrade from the trial, buy one US voice number, and turn on Conversation Relay by accepting its
   AI terms in the console. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (the primary one) and `TWILIO_FROM_NUMBER`.
   Nothing else needs configuring: each call carries its own addresses. Add a spending alert.
5. **Payments (Stripe).** Create a $49 monthly price. Add a webhook to `https://your-domain/stripe/webhook` for
   `checkout.session.completed`, `invoice.paid` and `customer.subscription.*`. Turn on the customer portal, with
   cancelling allowed. Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_ID`.
6. **Legal.** Have a lawyer check `Terms` and `Privacy` in [`src/views/marketing.tsx`](../src/views/marketing.tsx). Automated AI calls and call recording
   are regulated in the US and Canada.
7. **Deploy.** Any host that runs one container with a disk works. For Fly.io, [`fly.toml`](../fly.toml) is ready:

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
