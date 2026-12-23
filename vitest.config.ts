import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    env: {
      DEMO_MODE: "1",
      PUBLIC_URL: "https://crashmybot.test",
      TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`,
      TWILIO_AUTH_TOKEN: "test-token",
      TWILIO_FROM_NUMBER: "+12025550199",
      STRIPE_SECRET_KEY: "sk_test_x",
      STRIPE_WEBHOOK_SECRET: "whsec_test",
      STRIPE_PRICE_ID: "price_x",
      FREE_TESTS_PER_DAY: "3",
    },
  },
});
