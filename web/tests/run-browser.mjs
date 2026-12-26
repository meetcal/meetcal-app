import { spawn } from "node:child_process";

const args = ["test", ...process.argv.slice(2)];
const env = process.env;
if (!env.CI) env.PLAYWRIGHT_LAST_RUN_OUTPUT_FILE ??= "test-results/.last-run.json";
const start = (managed) => {
  const child = managed
    ? spawn("agent-station", ["run", "--profile", "browser-test", "--name", "meetcal-web", "--", "playwright", ...args], { stdio: "inherit" })
    : spawn("playwright", args, { stdio: "inherit" });
  const stop = () => child.kill("SIGTERM");
  const interrupt = () => child.kill("SIGINT");
  process.once("SIGTERM", stop);
  process.once("SIGINT", interrupt);
  child.once("close", () => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", stop);
  });
  child.once("error", (error) => {
    if (managed && error.code === "ENOENT") start(false);
    else throw error;
  });
  child.once("exit", (code, signal) => {
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
  });
};
start(!env.CI && !env.AGENT_LEASE_DIR && !env.ATLAS_CHECK_LOCK_TOKEN);
