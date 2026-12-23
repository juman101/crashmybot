import { startCleanup } from "./cleanup.ts";
import { billingReady, config, phoneReady, productionProblems } from "./config.ts";
import { recover } from "./engine/runner.ts";
import { recoverVerifications } from "./phone/verify.ts";
import { listen } from "./server.ts";

const problems = productionProblems();
if (problems.length) {
  console.error(`Not starting. Fix these settings first:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}

recoverVerifications();
recover();
startCleanup();
const server = listen(config.port, (port) => {
  console.log(`CrashMyBot is at ${config.publicOrigin} (port ${port})`);
  console.log(
    `Demo mode ${config.demo ? "on" : "off"}, phone calls ${phoneReady() ? "on" : "off"}, payments ${billingReady() ? "on" : "off"}`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    // Calls that are cut off here are tried again on the next start.
    setTimeout(() => process.exit(0), 1_000);
  });
}
