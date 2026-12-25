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
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  expect(await violations()).toEqual([]);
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
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
  const clerkUi = (await addedScripts()).find(({ src }) => src.includes("cdn.jsdelivr.net/npm/@clerk/ui@"));
  expect(clerkUi?.integrity).toMatch(/^sha384-/);
  expect(clerkUi?.crossorigin).toBe("anonymous");
  await expect(page.locator('script[src*="cdn.jsdelivr.net/npm/@clerk/ui@"]')).toHaveCount(0);
  expect(await page.evaluate(() => "__tampered" in window)).toBe(false);
  expect(await violations()).toEqual([]);
});
