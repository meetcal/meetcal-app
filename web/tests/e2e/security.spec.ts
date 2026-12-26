import { expect, test } from "@playwright/test";
import { mockAuth } from "./support/api";
import { openApp } from "./support/app";
import { enforceProductionCsp } from "./support/csp";

type AddedScript = { src: string; integrity: string | null; crossorigin: string | null };

declare global {
  interface Window {
    __addedScripts: AddedScript[];
  }
}

test("production CSP allows the Wasm app and authentication bootstrap", async ({ page }) => {
  const { violations } = await enforceProductionCsp(page);
  await mockAuth(page, { signedIn: false });

  await openApp(page, "/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Your Competition Schedule, Simplified",
  );
  await expect(page.getByRole("button", { name: "Sign In" })).toBeEnabled();
  expect(await violations()).toEqual([]);
});

test("the website and Schedule Builder keep private links out of PostHog", async ({ page }) => {
  await mockAuth(page, { signedIn: false });
  const analytics: string[] = [];
  await page.route(/\/posthog-[^/]+\.js|\.posthog\.com\//i, (route) => {
    analytics.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  for (const path of ["/results?athlete=Test+Athlete&membership=12345", "/link?code=TEST-1234", "/schedule-builder?meet=Test+Meet"]) {
    await openApp(page, path);
    await page.waitForLoadState("networkidle");
  }
  expect(analytics).toEqual([]);
});

test("an auth SDK file that fails its integrity check never runs", async ({ page }) => {
  await page.addInitScript(() => {
    window.__addedScripts = [];
    new MutationObserver((mutations) => {
      for (const node of mutations.flatMap((mutation) => [...mutation.addedNodes])) {
        if (node instanceof HTMLScriptElement && node.src) {
          window.__addedScripts.push({ src: node.src, integrity: node.getAttribute("integrity"), crossorigin: node.getAttribute("crossorigin") });
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const { violations } = await enforceProductionCsp(page);
  await page.route(/cdn\.jsdelivr\.net\/npm\/@clerk\//, (route) =>
    route.fulfill({
      contentType: "application/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: "window.__tampered = true; window.__internal_ClerkUICtor = function () {};",
    }),
  );
  const addedScripts = () => page.evaluate(() => window.__addedScripts);

  await page.goto("/");
  await expect(page.locator("header.site-header")).toBeVisible();
  await expect(page.locator("#app-loading")).toHaveCount(0);
  expect((await addedScripts()).filter(({ src }) => src.includes("@clerk/")), "a public page loads Clerk only when asked").toEqual([]);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page.getByRole("button", { name: "Sign In" })).toBeDisabled();
  const clerkUi = (await addedScripts()).find(({ src }) => src.includes("cdn.jsdelivr.net/npm/@clerk/ui@"));
  expect(clerkUi?.integrity).toMatch(/^sha384-/);
  expect(clerkUi?.crossorigin).toBe("anonymous");
  await expect(page.locator('script[src*="cdn.jsdelivr.net/npm/@clerk/ui@"]')).toHaveCount(0);
  expect(await page.evaluate(() => "__tampered" in window)).toBe(false);
  expect(await violations()).toEqual([]);
});
