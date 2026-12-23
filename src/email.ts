import { config } from "./config.ts";

async function send(to: string, subject: string, text: string) {
  if (!config.email.resendKey) {
    console.log(`\n--- email to ${to}: ${subject}\n${text}\n---\n`);
    return;
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.email.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.email.from, to: [to], subject, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
}

export const sendSignInLink = (to: string, token: string) =>
  send(
    to,
    "Your CrashMyBot sign-in link",
    `Open this link to sign in to CrashMyBot:\n\n${config.publicOrigin}/signin/${token}\n\nIt works once and runs out in 20 minutes. If you didn't ask for it, ignore this email.`,
  );

export const sendReportReady = (to: string, runId: string, worked: boolean) =>
  send(
    to,
    worked ? "Your bot's test report is ready" : "Your bot test did not finish",
    worked
      ? `The calls are done. See how your bot held up:\n\n${config.publicOrigin}/tests/${runId}`
      : `Too many calls failed for a fair report, so this test does not count towards your plan. See what happened:\n\n${config.publicOrigin}/tests/${runId}`,
  );
