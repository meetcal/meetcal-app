import { defineConfig, devices } from "@playwright/test";

const SCREEN_SPECS = ["**/layout.spec.ts", "**/marquee.spec.ts", "**/visual.spec.ts"];
const SLOW_4G_PHONE_SPEC = "**/performance.spec.ts";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  snapshotPathTemplate:
    "{testDir}/{testFilePath}-snapshots/{arg}-{projectName}-{platform}{ext}",
  reporter: process.env.CI
    ? [["line"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npx serve dist -l 4173 -c ../tests/serve.json",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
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
