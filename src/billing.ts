import Stripe from "stripe";
import { billingReady, config } from "./config.ts";
import { db, type User } from "./db.ts";
import { UserError } from "./limits.ts";
import { isPro } from "./plan.ts";

let client: Stripe | undefined;
function stripe(): Stripe {
  if (!billingReady()) throw new UserError("Payments are not switched on for this site yet.");
  return (client ??= new Stripe(config.stripe.secretKey));
}

export async function checkoutUrl(user: User): Promise<string> {
  if (isPro(user)) throw new UserError("You are already on the paid plan.");
  let customer = user.stripe_customer_id;
  if (!customer) {
    const created = await stripe().customers.create({ email: user.email }, { idempotencyKey: `customer-${user.id}` });
    customer = created.id;
    db.run("UPDATE users SET stripe_customer_id = ? WHERE id = ?", customer, user.id);
  }
  // Someone may have paid a moment ago in another tab.
  await syncCustomer(customer);
  if (isPro(db.one<User>("SELECT * FROM users WHERE id = ?", user.id)!)) return `${config.publicOrigin}/account`;
  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    customer,
    line_items: [{ price: config.stripe.priceId, quantity: 1 }],
    allow_promotion_codes: true,
    success_url: `${config.publicOrigin}/account?paid=1`,
    cancel_url: `${config.publicOrigin}/account`,
  });
  if (!session.url) throw new Error("Stripe gave no checkout address");
  return session.url;
}

export async function portalUrl(user: User): Promise<string> {
  if (!user.stripe_customer_id) throw new UserError("You have no payments yet.");
  const session = await stripe().billingPortal.sessions.create({
    customer: user.stripe_customer_id,
    return_url: `${config.publicOrigin}/account`,
  });
  return session.url;
}

/** Copies the customer's newest subscription from Stripe. Safe to repeat, in any order. */
export async function syncCustomer(customerId: string) {
  const { data } = await stripe().subscriptions.list({ customer: customerId, status: "all", limit: 10 });
  const live = ["active", "trialing"];
  const subscription = data.find((item) => live.includes(item.status)) ?? data[0];
  const item = subscription?.items.data[0];
  db.run(
    `UPDATE users SET stripe_subscription_id = ?, subscription_status = ?, period_start = ?, period_end = ?
     WHERE stripe_customer_id = ?`,
    subscription?.id ?? null,
    subscription?.status ?? null,
    item ? item.current_period_start * 1000 : null,
    item ? item.current_period_end * 1000 : null,
    customerId,
  );
}

export async function handleWebhook(rawBody: string, signature: string) {
  const event = await stripe().webhooks.constructEventAsync(rawBody, signature, config.stripe.webhookSecret);
  if (!/^(checkout\.session\.completed|customer\.subscription\.|invoice\.paid)/.test(event.type)) return;
  const { customer } = event.data.object as { customer?: string | { id: string } | null };
  if (customer) await syncCustomer(typeof customer === "string" ? customer : customer.id);
}

export async function cancelNow(user: User) {
  if (user.stripe_subscription_id && user.subscription_status !== "canceled") {
    await stripe().subscriptions.cancel(user.stripe_subscription_id);
  }
}
