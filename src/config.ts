import path from "node:path";

const env = process.env;
const production = env.NODE_ENV === "production";

function text(name: string, fallback = ""): string {
  return env[name]?.trim() || fallback;
}

const publicUrl = new URL(text("PUBLIC_URL", "http://localhost:4310"));

export const config = {
  production,
  port: Number(text("PORT", "4310")),
  publicOrigin: publicUrl.origin,
  dataDir: path.resolve(text("DATA_DIR", "data")),
  /** Header that holds the visitor's address when a host's proxy sits in front, e.g. "fly-client-ip". */
  clientIpHeader: text("CLIENT_IP_HEADER"),

  companyName: text("COMPANY_NAME", "CrashMyBot"),
  /** Shown in the footer. The license asks anyone who runs a changed copy to link to its source. */
  sourceUrl: text("SOURCE_URL", "https://github.com/juman101/crashmybot"),
  supportEmail: text("SUPPORT_EMAIL", "support@example.com"),

  /** Canned conversations, so the site can be tried without any accounts. Never in production. */
  demo: text("DEMO_MODE") === "1",
  model: text("CLAUDE_MODEL", "claude-opus-5-6"),

  twilio: {
    accountSid: text("TWILIO_ACCOUNT_SID"),
    authToken: text("TWILIO_AUTH_TOKEN"),
    from: text("TWILIO_FROM_NUMBER"),
  },
  stripe: {
    secretKey: text("STRIPE_SECRET_KEY"),
    webhookSecret: text("STRIPE_WEBHOOK_SECRET"),
    priceId: text("STRIPE_PRICE_ID"),
  },
  email: {
    resendKey: text("RESEND_API_KEY"),
    from: text("EMAIL_FROM", "CrashMyBot <hello@example.com>"),
  },

  freeTestsPerDay: Number(text("FREE_TESTS_PER_DAY", "20")),
};

export const phoneReady = () =>
  Boolean(config.twilio.accountSid && config.twilio.authToken && config.twilio.from) &&
  config.publicOrigin.startsWith("https://");

export const billingReady = () => Boolean(config.stripe.secretKey && config.stripe.webhookSecret && config.stripe.priceId);

/** Problems that must stop a production start. */
export function productionProblems(): string[] {
  if (!config.production) return [];
  const problems: string[] = [];
  if (config.demo) problems.push("DEMO_MODE must be off");
  if (!config.publicOrigin.startsWith("https://")) problems.push("PUBLIC_URL must start with https://");
  if (!config.email.resendKey) problems.push("RESEND_API_KEY is needed to email sign-in links");
  if (config.email.from.includes("example.com")) problems.push("EMAIL_FROM must be your own address");
  if (config.supportEmail.includes("example.com")) problems.push("SUPPORT_EMAIL must be your own address");
  if (!env.ANTHROPIC_API_KEY) problems.push("ANTHROPIC_API_KEY is needed to run tests");
  return problems;
}
