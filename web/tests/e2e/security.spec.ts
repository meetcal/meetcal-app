import { expect, test, type Request } from "@playwright/test";
import { mockAuth } from "./support/api";
import { openApp } from "./support/app";
import { enforceProductionCsp } from "./support/csp";
import { heldAnswer } from "./support/timing";

test.use({ storageState: { cookies: [], origins: [] } });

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
    const banner = page.getByRole("complementary", { name: "Allow Website Analytics?" });
    await expect(banner).toBeInViewport();
    await expect(banner.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    await banner.getByRole("button", { name: "Close Preferences" }).click();
    await expect(banner).toBeHidden();
    await page.waitForLoadState("networkidle");
  }
  await page.getByRole("button", { name: "Cookie Preferences" }).click();
  await page.getByRole("button", { name: "Decline", exact: true }).click();
  await openApp(page, "/");
  await expect(page.getByRole("button", { name: "Cookie Preferences" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeHidden();
  await page.waitForLoadState("networkidle");
  expect(analytics).toEqual([]);
});

test("visitors can withdraw consent before the app finishes loading", async ({ page }) => {
  const { held, release } = heldAnswer();
  await page.route(/_bg\.wasm$/, async (route) => {
    await held;
    await route.continue();
  });
  const events: string[] = [];
  await page.route(/\.posthog\.com\//, (route) => {
    events.push(route.request().url());
    return route.abort();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  try {
    await page.getByRole("button", { name: "Accept" }).click();
    const preferences = page.getByRole("button", { name: "Cookie Preferences" });
    await expect(preferences).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await preferences.click();
    await expect(page.getByText(/Analytics are on/)).toBeVisible();
    await page.getByRole("button", { name: "Decline" }).click();
  } finally {
    release();
  }
  await expect(page.locator("footer").getByRole("button", { name: "Cookie Preferences" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(events).toEqual([]);
});

test("opt-in sends only fixed events and route names until consent is withdrawn", async ({ page }) => {
  const { violations } = await enforceProductionCsp(page);
  await mockAuth(page, { signedIn: false });
  const events: Request[] = [];
  await page.context().route(/\.posthog\.com\//, (route) => {
    events.push(route.request());
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { status: 1 } });
  });
  const other = await page.context().newPage();
  await openApp(other, "/");
  const otherBanner = other.getByRole("complementary", { name: "Allow Website Analytics?" });
  await expect(otherBanner).toBeVisible();
  await page.bringToFront();
  const banner = page.getByRole("complementary", { name: "Allow Website Analytics?" });
  await openApp(page, "/results?athlete=Test+Athlete&membership=12345#private");
  await banner.getByRole("button", { name: "Accept" }).click();
  await expect(banner).toBeHidden();
  await expect(otherBanner).toBeHidden();
  await expect.poll(() => events.length).toBe(1);
  await page.locator("footer").getByRole("link", { name: "Privacy Policy" }).click();
  await expect.poll(() => events.length).toBe(2);
  for (const path of ["/link?code=SECRET", "/submit-meet", "/unknown-athlete", "/schedule-builder?meet=Secret#private"]) {
    await openApp(page, path);
    await expect(banner).toBeHidden();
    await page.waitForLoadState("networkidle");
  }
  await page.locator(".footer-cta").evaluateAll((links) => {
    for (const link of links) link.addEventListener("click", (event) => event.preventDefault());
  });
  await page.getByRole("link", { name: "Download for iOS" }).click();
  await expect.poll(() => events.length).toBe(4);
  await page.getByRole("link", { name: "Download for Android" }).click();
  await expect.poll(() => events.length).toBe(5);
  expect(await violations()).toEqual([]);
  const preferences = page.getByRole("button", { name: "Cookie Preferences" });
  await preferences.click();
  await expect(banner.getByText(/Analytics are on/)).toBeVisible();
  await banner.getByRole("button", { name: "Decline" }).click();
  await expect(preferences).toBeFocused();
  await page.getByRole("link", { name: "Download for Android" }).click();
  await other.bringToFront();
  await other.getByRole("button", { name: "Cookie Preferences" }).click();
  await expect(otherBanner.getByText(/Analytics are off/)).toBeVisible();
  await otherBanner.press("Escape");
  await other.locator("footer a[href='/privacy']").click();
  await expect(other).toHaveURL(/\/privacy$/);
  await other.close();
  await openApp(page, "/");
  await expect(banner).toBeHidden();
  await preferences.click();
  await expect(banner.getByText(/Analytics are off/)).toBeVisible();
  await page.waitForLoadState("networkidle");
  const expected = [
    ["$pageview", "/results"], ["$pageview", "/privacy"], ["$pageview", "/schedule-builder"],
    ["ios_store_clicked", "/schedule-builder"], ["android_store_clicked", "/schedule-builder"],
  ];
  expect(events).toHaveLength(expected.length);
  const ids = new Set<string>();
  for (const [index, request] of events.entries()) {
    const [event, path] = expected[index];
    expect(request.url()).toBe("https://us.i.posthog.com/i/v0/e/");
    expect(request.method()).toBe("POST");
    expect(await request.headerValue("referer")).toBeNull();
    expect(await request.headerValue("cookie")).toBeNull();
    const body = request.postDataJSON();
    expect(body).toEqual({
      api_key: "phc_test_placeholder", event, distinct_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
      properties: { $current_url: path, $geoip_disable: true, $process_person_profile: false },
    });
    ids.add(body.distinct_id);
  }
  expect(ids.size).toBe(events.length);
});

test("unavailable storage cannot grant analytics consent", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", {
    get() { throw new DOMException("Storage blocked", "SecurityError"); },
  }));
  const events: string[] = [];
  await page.route(/\.posthog\.com\//, (route) => {
    events.push(route.request().url());
    return route.abort();
  });
  await openApp(page, "/");
  const banner = page.getByRole("complementary", { name: "Allow Website Analytics?" });
  await banner.getByRole("button", { name: "Accept" }).click();
  await expect(banner.getByText(/Couldn’t save your choice. Analytics are off/)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(events).toEqual([]);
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
