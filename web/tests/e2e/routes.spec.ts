import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectLandmarks } from "./support/accessibility";
import { mockAuth } from "./support/api";
import { expectLiveApp, openApp } from "./support/app";
import { protectedDataRoutes, publicRoutes, signedInRoutes } from "./support/routes";

for (const [path, heading] of publicRoutes) {
  test(`${path} renders its primary content`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.locator("footer.site-footer")).toBeVisible();
  });
}

for (const [path, topic] of protectedDataRoutes) {
  test(`${path} deep link reaches a sign-in that keeps its topic`, async ({ page }) => {
    await mockAuth(page, { signedIn: false });
    await page.goto(path);
    await expect(page.locator("header.site-header")).toBeVisible();
    await expect(page.locator("footer.site-footer")).toBeVisible();
    await expect(page.getByText("Sign In to Continue")).toBeVisible();
    await expect(page.locator(".access-topic")).toHaveText(topic);
    await expect(page.locator("h1")).toHaveText("Sign in to MeetCal");
    await expect(page.getByText("This page needs a MeetCal account and a subscription.")).toBeVisible();
    await expect(page.locator("main").getByRole("link", { name: "See Plans and Prices" })).toHaveAttribute("href", "/pricing");
  });
}

for (const [path, heading] of signedInRoutes) {
  test(`${path} asks a signed-out visitor to sign in, without the subscription gate`, async ({ page }) => {
    await mockAuth(page, { signedIn: false });
    await page.goto(path);
    await expect(page.locator("header.site-header")).toBeVisible();
    await expect(page.locator("footer.site-footer")).toBeVisible();
    await expect(page.locator(".access-topic")).toHaveText(heading);
    await expect(page.locator("h1")).toHaveText("Sign in to MeetCal");
    await expect(page.locator(".access-requirements")).toHaveCount(0);
  });

  test(`${path} is kept out of the site navigation`, async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(`header a[href^="${path}"], footer a[href^="${path}"]`)).toHaveCount(0);
  });
}

test("unknown routes render the not-found page", async ({ page }) => {
  await page.goto("/does-not-exist");
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
  await expect(page.locator("header.site-header")).toBeVisible();
  await page.getByRole("link", { name: "Browse Competition Data" }).click();
  await expect(page).toHaveURL(/\/comp-data$/);
  await page.goto("/does-not-exist");
  await page.getByRole("link", { name: "Go to the Home Page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your Competition Schedule, Simplified" })).toBeVisible();
});

test("the canonical link follows navigation into and out of the Not Found page", async ({ page }) => {
  await page.route("**/does-not-exist", (route) =>
    route.fulfill({ status: 404, contentType: "text/html", path: "dist/404.html" }),
  );
  const canonical = page.locator('link[rel="canonical"]');
  await page.goto("/does-not-exist");
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
  await expect(canonical).toHaveCount(0);

  await page.getByRole("link", { name: "Go to the Home Page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your Competition Schedule, Simplified" })).toBeVisible();
  await expect(canonical).toHaveCount(1);
  await expect(canonical).toHaveAttribute("href", "https://www.meetcal.app/");

  await page.goBack();
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
  await expect(canonical).toHaveCount(0);

  await page.goForward();
  await expect(canonical).toHaveAttribute("href", "https://www.meetcal.app/");
});

test("subscription page only offers mobile-store handoffs", async ({ page }) => {
  await page.goto("/subscription");
  await expect(page.getByRole("link", { name: "Open on iPhone or iPad" })).toHaveAttribute("href", /apps\.apple\.com/);
  await expect(page.getByRole("link", { name: "Open on Android" })).toHaveAttribute("href", /play\.google\.com/);
  await expect(page.getByText(/created and managed only in the mobile app/i)).toBeVisible();
  await expect(page.getByText(/open My Profile, then Customer Support/i)).toBeVisible();
});

test("every app download link offers both the App Store and Google Play", async ({ page }) => {
  await page.goto("/");
  const footer = page.locator("footer.site-footer");
  await expect(footer.getByRole("link", { name: "Download for iOS" })).toHaveAttribute("href", /apps\.apple\.com/);
  await expect(footer.getByRole("link", { name: "Download for Android" })).toHaveAttribute("href", /play\.google\.com/);
  const appCard = page.locator(".interaction-card").filter({ hasText: "The app" });
  await expect(appCard.getByRole("link", { name: /iPhone or iPad/ })).toHaveAttribute("href", /apps\.apple\.com/);
  await expect(appCard.getByRole("link", { name: /Android/ })).toHaveAttribute("href", /play\.google\.com/);
});

test("the CLI card's Cargo command installs a release from this repository", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".cli-command code").filter({ hasText: "cargo install" })).toHaveText(
    /^cargo install --locked --git https:\/\/github\.com\/meetcal\/meetcal-app\.git --tag cli-v\d+\.\d+\.\d+ meetcal$/,
  );
});

async function answerCopies(page: Page, copiesAllowed: number) {
  await page.addInitScript((allowed) => {
    let asked = 0;
    const writeText = () => (asked++ < allowed ? Promise.resolve() : Promise.reject(new DOMException("denied", "NotAllowedError")));
    Object.defineProperty(Clipboard.prototype, "writeText", { value: writeText });
  }, copiesAllowed);
}

test("a copy button says copied only when the command reached the clipboard", async ({ page }) => {
  await answerCopies(page, 1);
  await openApp(page, "/");
  await page.getByRole("button", { name: "Copy Homebrew install command" }).click();
  await expect(page.getByRole("button", { name: "Homebrew install command copied" })).toBeVisible();
});

test("a refused copy selects the command instead of saying copied", async ({ page }) => {
  await answerCopies(page, 0);
  await openApp(page, "/");
  await page.getByRole("button", { name: "Copy Homebrew install command" }).click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("brew tap meetcal/tap && brew install meetcal");
  await expect(page.getByRole("button", { name: "Homebrew install command copied" })).toHaveCount(0);
});

test("a copy refused right after a successful one takes the copied state back", async ({ page }) => {
  await page.clock.install();
  await answerCopies(page, 1);
  await openApp(page, "/");
  await page.getByRole("button", { name: "Copy Homebrew install command" }).click();
  await page.getByRole("button", { name: "Homebrew install command copied" }).click();
  await expect(page.getByRole("button", { name: "Copy Homebrew install command" })).toBeVisible();
});

test("a copy starts inside the click, while Safari still allows it", async ({ page }) => {
  await openApp(page, "/");
  const started = await page.getByRole("button", { name: "Copy Homebrew install command" }).evaluate((button: HTMLButtonElement) => {
    let asked = false;
    const writeText = () => {
      asked = true;
      return Promise.resolve();
    };
    Object.defineProperty(Clipboard.prototype, "writeText", { value: writeText });
    button.click();
    return asked;
  });
  expect(started).toBe(true);
});

test("legal pages expose the declared privacy services and cross-link", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByText("Clerk, for authentication and account management.", { exact: true })).toBeVisible();
  await expect(page.getByText(/RevenueCat, Apple, and Google, for subscriptions/i)).toBeVisible();
  await expect(page.getByText("PostHog, for product analytics and diagnostics.", { exact: true })).toBeVisible();
  await expect(page.getByText("OneSignal, for push notifications, in-app messages, and email.", { exact: true })).toBeVisible();
  await expect(page.getByText("Sentry, for crash and error diagnostics.", { exact: true })).toBeVisible();
  await expect(page.getByText(/asks for permission to send notifications/i)).toBeVisible();
  await expect(page.getByText(/open My Profile, then Delete Your Account/i)).toBeVisible();
  await expect(page.getByText(/only through the MeetCal mobile app/i)).toBeVisible();
  await expect(page.getByText(/Website analytics are off by default\. If you select Accept/i)).toBeVisible();
  await expect(page.getByText(/open Cookie Preferences in the website footer\. Select Decline to stop future analytics requests/i)).toBeVisible();
  await expect(page.getByText(/manage analytics through available browser or device controls/i)).toHaveCount(0);
  await expect(page.getByText(/does not affect analytics in the mobile app/i)).toHaveCount(0);
  await expect(page.getByText(/update to the latest version of the app, open My Profile, and use Share Usage Analytics/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "12. Marketing Communications" })).toBeVisible();
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "8. Subscriptions, Cancellation, and Refunds" })).toBeVisible();
  await expect(page.getByText("4030 Wake Forest Rd Ste 349, Raleigh, NC 27609")).toBeVisible();
  await page.getByRole("link", { name: "Privacy Policy" }).first().click();
  await expect(page).toHaveURL(/\/privacy$/);
});

test("routes expose specific titles, descriptions, canonicals, and indexing rules", async ({ page }) => {
  const expectations = [
    ["/", /Weightlifting Meet Schedules/, "index, follow"],
    ["/features", /MeetCal Features/, "index, follow"],
    ["/privacy", /Privacy Policy/, "index, follow"],
    ["/terms", /Terms of Use/, "index, follow"],
    ["/subscription", /Manage Your MeetCal Subscription/, "noindex, nofollow"],
    ["/link", /Approve a MeetCal CLI Sign-In/, "noindex, nofollow"],
    ["/submit-meet", /Submit a Meet/, "noindex, nofollow"],
    ["/wrapped", /Weightlifting Athlete Wrapped by MeetCal/, "index, follow"],
    ["/pricing", /Plans and Prices/, "index, follow"],
    ["/weightlifting-rankings", /Rankings Explained/, "index, follow"],
    ["/weightlifting-records", /Records Explained/, "index, follow"],
    ["/weightlifting-meets", /Meets Explained/, "index, follow"],
    ["/schedule-builder", /Schedule Builder/, "index, follow"],
    ["/qualifying-totals", /Weightlifting Qualifying Totals/, "noindex, nofollow"],
  ] as const;
  for (const [path, title, robots] of expectations) {
    await page.goto(path);
    await expect(page).toHaveTitle(title);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /.{40,}/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", robots);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://www.meetcal.app${path}`);
  }
  await page.goto("/does-not-exist");
  await expect(page).toHaveTitle(/Page Not Found/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
});

test("starting the app leaves one title, one footer, one main heading and one copy of the structured data", async ({ page }) => {
  test.slow();
  await mockAuth(page, { signedIn: false });
  for (const path of [...[...publicRoutes, ...protectedDataRoutes, ...signedInRoutes].map(([path]) => path), "/submit-meet"]) {
    const file = path === "/" ? "dist/index.html" : `dist/seo${path}.html`;
    const served = await readFile(file, "utf8");
    await page.route((url) => url.pathname === path, (route) => route.fulfill({ contentType: "text/html", body: served }));
    await openApp(page, path);
    await expect(page.locator("footer.site-footer"), `${path} footers`).toHaveCount(1);
    await expect(page.locator("footer.site-footer").getByRole("button", { name: "Cookie Preferences" }), `${path} Cookie Preferences`).toHaveCount(1);
    await expect(page.locator("h1"), `${path} main headings`).toHaveCount(1);
    await expect(page.locator("title"), `${path} titles`).toHaveCount(1);
    const data = await page.locator('script[type="application/ld+json"]').allTextContents();
    const servedData = [...served.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((match) => match[1]);
    expect(data.map((text) => JSON.parse(text)), `${path} structured data`).toEqual(servedData.map((text) => JSON.parse(text ?? "")));
  }
});

test.describe("on New Year's Eve in the United States", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("the running app's copyright year is the UTC year the build stamps", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-31T20:00:00-08:00"));
    await openApp(page, "/");
    await expect(page.locator("footer.site-footer")).toContainText("© 2027 MeetCal LLC. All rights reserved.");
  });
});

test("structured data follows internal navigation and Back", async ({ page }) => {
  const served = await readFile("dist/seo/features.html", "utf8");
  await page.route((url) => url.pathname === "/features", (route) => route.fulfill({ contentType: "text/html", body: served }));
  await openApp(page, "/features");
  const data = page.locator('script[type="application/ld+json"]');
  const original = await data.textContent();
  expect(original).toContain("MobileApplication");
  await page.locator("footer").getByRole("link", { name: "Privacy Policy" }).click();
  await expect(page).toHaveTitle(/Privacy Policy/);
  await expect(data).toHaveJSProperty("textContent", (await readFile("shells/privacy.jsonld", "utf8")).trim());
  await page.goBack();
  await expect(data).toHaveJSProperty("textContent", original);
});

test("a signed-out visitor learns before the gate what competition data needs and costs", async ({ page }) => {
  await openApp(page, "/");
  const card = page.locator(".interaction-card").filter({ hasText: "Explore Competition Data" });
  await expect(card.getByText(/sign-in and a subscription/i)).toBeVisible();
  await card.getByRole("link", { name: "See Plans and Prices" }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  for (const text of ["Free", "Monthly", "$6", "Yearly", "$48", "Quarterly", "$7.99", "$24.99", "Lifetime", "Athlete Wrapped", "Schedule Builder"]) {
    await expect(page.locator("main").getByText(text).first()).toBeVisible();
  }
  await expect(page.locator("main").getByText(/created and managed only in the mobile app/i)).toBeVisible();
});

test("footer uses valid, non-nested interactive links", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("a button, button a")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Legal" })).toBeVisible();
  await expect(page.locator('a[target="_blank"]:not([rel~="noopener"])')).toHaveCount(0);
});

test("public pages have no accessibility violations", async ({ page }) => {
  test.slow();
  for (const [path] of publicRoutes) {
    await openApp(page, path);
    await expectAccessible(page);
  }
});

test("every page has one top-level banner, main and contentinfo landmark", async ({ page }) => {
  test.slow();
  for (const path of [...publicRoutes.map(([path]) => path), "/qualifying-totals", "/does-not-exist"]) {
    await page.goto(path);
    await expect(page.locator("header.site-header")).toBeVisible();
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.locator("main header, main footer, main main")).toHaveCount(0);
    await expect(page.getByRole("banner")).toHaveCount(1);
    await expect(page.getByRole("contentinfo")).toHaveCount(1);
    await expectLandmarks(page);
  }
});

async function clickHeaderLink(page: Page, name: string) {
  const mobileMenu = page.locator('summary[aria-label="Open navigation menu"]');
  if (await mobileMenu.isVisible()) await mobileMenu.click();
  await page.locator("header.site-header").getByRole("link", { name, exact: true }).filter({ visible: true }).first().click();
}

const markDocument = (page: Page) => page.evaluate(() => Object.assign(window, { __sameDocument: true }));
const isSameDocument = (page: Page) => page.evaluate(() => "__sameDocument" in window);
const loadedWasm = (page: Page) =>
  page.evaluate(() => [...new Set(performance.getEntriesByType("resource").map(({ name }) => new URL(name).pathname))].filter((path) => path.endsWith("_bg.wasm")));

test("the Schedule Builder is its own app: links into it and out of it load a whole page", async ({ page }) => {
  await mockAuth(page, { signedIn: false });
  await openApp(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: "Your Competition Schedule, Simplified" })).toBeVisible();
  expect(await loadedWasm(page)).toEqual([expect.stringMatching(/^\/meetcal-web-[0-9a-f]+_bg\.wasm$/)]);

  await markDocument(page);
  await clickHeaderLink(page, "Features");
  await expect(page).toHaveURL(/\/features$/);
  expect(await isSameDocument(page), "a link inside the site stays in the site's app").toBe(true);

  await clickHeaderLink(page, "Schedule Builder");
  await expect(page).toHaveURL(/\/schedule-builder$/);
  await expect(page.getByRole("heading", { level: 1, name: "Schedule Builder" })).toBeVisible();
  await expectLiveApp(page);
  expect(await isSameDocument(page), "the header's Schedule Builder link loads the builder's own page").toBe(false);
  expect(await loadedWasm(page)).toEqual([expect.stringMatching(/^\/meetcal-web-schedule-builder-[0-9a-f]+_bg\.wasm$/)]);

  await markDocument(page);
  await clickHeaderLink(page, "Features");
  await expect(page).toHaveURL(/\/features$/);
  await expect(page.getByRole("heading", { level: 1, name: "Everything You Need Before the Bar Is Loaded" })).toBeVisible();
  await expectLiveApp(page);
  expect(await isSameDocument(page), "a link out of the builder loads the site's page").toBe(false);
  expect(await loadedWasm(page)).toEqual([expect.stringMatching(/^\/meetcal-web-[0-9a-f]+_bg\.wasm$/)]);
});
