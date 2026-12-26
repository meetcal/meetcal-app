import { basename } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.AGENT_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid AGENT_PORT");
const baseURL = `http://127.0.0.1:${port}`;
const lease = process.env.AGENT_LEASE_DIR;

const SCREEN_SPECS = ["**/layout.spec.ts", "**/marquee.spec.ts", "**/visual.spec.ts"];
const SLOW_4G_PHONE_SPEC = "**/performance.spec.ts";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : lease ? Number(process.env.AGENT_STATION_CPUS ?? 1) : undefined,
  outputDir: lease ? `test-results/${basename(lease)}` : "test-results",
  snapshotPathTemplate:
    "{testDir}/{testFilePath}-snapshots/{arg}-{projectName}-{platform}{ext}",
  reporter: process.env.CI
    ? [["line"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : "list",
  use: {
    baseURL,
    storageState: {
      cookies: [],
      origins: [{ origin: baseURL, localStorage: [{ name: "meetcal:website-analytics:v1", value: "decline" }] }],
    },
    screenshot: "only-on-failure",
    trace: "on-first-retry",
  },
  webServer: {
    command: `npx serve dist -l ${port} -c ../tests/serve.json`,
    url: baseURL,
    reuseExistingServer: !process.env.CI && !lease && !process.env.AGENT_PORT,
    timeout: 30_000,
  },
  projects: [
    {
      name: "desktop-chromium",
      testIgnore: SLOW_4G_PHONE_SPEC,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "desktop-webkit",
      testMatch: SCREEN_SPECS,
      use: { ...devices["Desktop Safari"] },
    },
    {
      name: "mobile-chromium",
      testMatch: [...SCREEN_SPECS, SLOW_4G_PHONE_SPEC],
      use: { ...devices["Pixel 7"] },
    },
    {
      name: "small-mobile-chromium",
      testMatch: SCREEN_SPECS,
      use: { ...devices["iPhone SE"], browserName: "chromium" },
    },
    {
      name: "mobile-webkit",
      testIgnore: SLOW_4G_PHONE_SPEC,
      use: { ...devices["iPhone 13"] },
    },
  ],
});
