import { expect, test, type Page } from "@playwright/test";
import { clubMeets, nameSuggestions } from "./support/answers";
import { errorAnswer, mockAuth, routeAction, routeQuery } from "./support/api";
import { expectStays, heldAnswer } from "./support/timing";
import { wireRow } from "./support/wire";

const ACCESS_PASS = "accessPass:pass";
const AGE_GROUP = "ageGroups:mine";

function countDataReads(page: Page) {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(".convex.cloud/api/query") && request.method() === "POST") {
      const path = String(request.postDataJSON()?.path);
      if (path !== ACCESS_PASS && path !== AGE_GROUP) reads.push(path);
    }
  });
  return reads;
}

async function openFromHeader(page: Page, path: string) {
  await page.locator(`.site-nav a[href="${path}"]`).dispatchEvent("click");
  await expect(page).toHaveURL(new RegExp(`${path.replace("?", "\\?")}$`));
}

const paywall = (page: Page) => page.getByRole("heading", { level: 1, name: "Continue in the MeetCal App" });
const signIn = (page: Page) => page.locator(".access-heading").getByText("Sign In to Continue");
const accessError = (page: Page) => page.getByRole("heading", { level: 1, name: "We Couldn’t Verify Your Access" });

test("signed out, a data page shows the sign-in that returns to it, and reads no data", async ({ page }) => {
  const { passRequests, signInMounts } = await mockAuth(page, { signedIn: false });
  const reads = countDataReads(page);

  await page.goto("/results?athlete=Ann%20Lee");
  await expect(signIn(page)).toBeVisible();
  await expect.poll(async () => (await signInMounts()).length).toBeGreaterThan(0);
  const [options] = await signInMounts();
  expect(options.fallbackRedirectUrl).toBe(page.url());
  expect(options.signUpFallbackRedirectUrl).toBe(page.url());
  expect(String(options.fallbackRedirectUrl)).toContain("/results?athlete=Ann%20Lee");
  expect(reads).toEqual([]);
  expect(passRequests).toEqual([]);
});

test("a subscriber's data page asks Convex for the pass first, then reads its data", async ({ page }) => {
  const { accessCalls } = await mockAuth(page);
  const order: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(".convex.cloud/api/query") && request.method() === "POST") {
      const path = String(request.postDataJSON()?.path);
      if (path !== AGE_GROUP) order.push(path);
    }
  });
  await routeQuery(page, "reference:standards", () => []);

  await page.goto("/standards");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
  await expect.poll(() => order).toEqual([ACCESS_PASS, "reference:standards"]);
  expect(accessCalls).toEqual(["pass"]);
});

test("signed in without the subscription, Convex's refusal shows the paywall, which reads no data", async ({ page }) => {
  const { accessCalls, entitlementRefreshes } = await mockAuth(page, {
    serverEntitled: false,
    refreshGrants: false,
  });
  const reads = countDataReads(page);

  await page.goto("/records");
  await expect(paywall(page)).toBeVisible();
  await expect(page.getByRole("link", { name: "Open on iPhone or iPad" })).toBeVisible();
  expect(accessCalls).toEqual(["pass", "refresh"]);
  expect(entitlementRefreshes).toEqual(["Bearer token_user_ci"]);
  expect(reads).toEqual([]);
});

const returnToTab = async (page: Page) => {
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
};

test("an unpaid user who subscribes in the app gets in on returning to the tab: refresh, then the pass, then the data", async ({ page }) => {
  const { server, accessCalls } = await mockAuth(page, { serverEntitled: false, refreshGrants: false });
  await routeQuery(page, "reference:records", () => []);

  await page.goto("/records");
  await expect(paywall(page)).toBeVisible();
  expect(accessCalls).toEqual(["pass", "refresh"]);

  server.refreshGrants = true;
  await returnToTab(page);
  await expect(page.getByRole("cell", { name: "No records match these filters." })).toBeVisible();
  expect(accessCalls).toEqual(["pass", "refresh", "pass", "refresh", "pass"]);
});

const recoveries: Record<string, (page: Page) => Promise<void>> = {
  "pressing Try Again": (page) => page.getByRole("button", { name: "Try Again" }).click(),
  "returning to the tab": returnToTab,
};

for (const [how, recover] of Object.entries(recoveries)) test(`a returning buyer sees no paywall while verification is pending and gets in on ${how}`, async ({ page }) => {
  const { server } = await mockAuth(page, { serverEntitled: false, refreshGrants: false });
  const reads = countDataReads(page);
  const verification = heldAnswer();
  await page.goto("/standards");
  await expect(paywall(page)).toBeVisible();
  await routeAction(page, "entitlements:refresh", async () => {
    await verification.held;
    return errorAnswer("Server Error", { status: 503, error: "subscription verification pending" });
  });
  await returnToTab(page);
  await expect(page.getByText("Checking your access")).toBeAttached();
  await expect(paywall(page)).toHaveCount(0);
  verification.release();
  await expect(accessError(page)).toBeVisible();
  expect(reads).toEqual([]);
  server.entitled = true;
  await routeQuery(page, "reference:standards", ({ pass }) => {
    expect(pass).toBe(server.pass);
    return [];
  });
  await recover(page);
  await expect(page.getByRole("cell", { name: "No standards match these filters." })).toBeVisible();
  expect(reads).toEqual(["reference:standards"]);
});

test("a pass Convex refuses as signed out (401) shows the sign-in, not the paywall", async ({ page }) => {
  await mockAuth(page);
  await routeQuery(page, ACCESS_PASS, () =>
    errorAnswer("Server Error", { status: 401, error: "unauthorized" }),
  );
  const reads = countDataReads(page);

  await page.goto("/standards");
  await expect(signIn(page)).toBeVisible();
  await expect(paywall(page)).toHaveCount(0);
  expect(reads).toEqual([]);
});

for (const failure of ["answers 503", "cannot be reached"] as const) {
  test(`when the pass ${failure}, the data page shows the error, not the paywall, and Try Again asks again`, async ({ page }) => {
    const { server, passRequests } = await mockAuth(page);
    let reachable = failure !== "cannot be reached";
    server.unavailable = failure === "answers 503";
    await routeQuery(page, ACCESS_PASS, (_args, route) => (reachable ? route.fallback() : route.abort("failed")));
    await routeQuery(page, "reference:standards", () => []);
    const reads = countDataReads(page);

    await page.goto("/standards");
    await expect(accessError(page)).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("MeetCal couldn't check your subscription right now");
    await expect(paywall(page)).toHaveCount(0);
    expect(reads).toEqual([]);

    server.unavailable = false;
    reachable = true;
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByRole("cell", { name: "No standards match these filters." })).toBeVisible();
    expect(passRequests.at(-1)).toBe("Bearer token_user_ci");
  });
}

test("moving between data pages and Clerk updates for the same user keep the page and its access", async ({ page }) => {
  const { passRequests, notify } = await mockAuth(page);
  await routeQuery(page, "reference:records", () => []);
  await routeQuery(page, "reference:standards", () => []);
  await routeQuery(page, "results:search", () => nameSuggestions([]));

  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.fill("Ann Lee");

  await notify();
  await expectStays(page, async () => {
    await expect(page.getByRole("status").filter({ hasText: "Checking your access" })).toHaveCount(0);
    await expect(athleteSearch).toHaveValue("Ann Lee");
  });

  const checking: string[] = [];
  await page.exposeFunction("__sawChecking", (path: string) => checking.push(path));
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.body.textContent?.includes("Checking your access")) {
        (window as unknown as { __sawChecking: (path: string) => void }).__sawChecking(location.pathname);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await openFromHeader(page, "/records");
  await expect(page.getByRole("heading", { level: 1, name: "Records" })).toBeVisible();
  await openFromHeader(page, "/standards");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();

  expect(checking).toEqual([]);
  expect(passRequests).toHaveLength(1);
});

test("switching to an unsubscribed user or signing out locks an open data page", async ({ page }) => {
  const { setUser } = await mockAuth(page);
  await routeQuery(page, "reference:standards", () => []);

  await page.goto("/standards");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();

  await setUser("user_other");
  await expect(paywall(page)).toBeVisible();

  await setUser(null);
  await expect(signIn(page)).toBeVisible();

  await setUser("user_ci");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
});

for (const unreachable of ["Convex", "Clerk"] as const) {
  test(`a background check after the held pass ran out that cannot reach ${unreachable} keeps the open page and sends no read without a pass`, async ({ page }) => {
    await page.clock.install();
    const { server, passRequests, loseTokens } = await mockAuth(page);
    server.rotatesInMs = 0;
    await routeQuery(page, "reference:recordCategories", () => [wireRow("reference:recordCategories", { record_type: "IWF" })]);
    await routeQuery(page, "reference:records", () => []);
    let standardsReads = 0;
    await routeQuery(page, "reference:standards", () => {
      standardsReads += 1;
      return [];
    });

    await page.goto("/records");
    await expect(page.getByRole("cell", { name: "No records match these filters." })).toBeVisible();
    await expect(page.getByLabel("Organization").getByRole("option", { name: "IWF" })).toBeAttached();
    expect(passRequests).toHaveLength(1);

    await page.clock.fastForward("11:00");
    if (unreachable === "Convex") server.unavailable = true;
    else await loseTokens();
    await openFromHeader(page, "/standards");
    await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("MeetCal couldn't check your subscription right now");
    if (unreachable === "Convex") expect(passRequests.length).toBeGreaterThan(1);
    else expect(passRequests).toHaveLength(1);
    expect(standardsReads).toBe(0);
    await expect(accessError(page)).toHaveCount(0);
  });
}

test("a signed-in visit to a public page never asks for the pass; the first data page does", async ({ page }) => {
  const { passRequests } = await mockAuth(page);
  await routeQuery(page, "reference:standards", () => []);

  await page.goto("/");
  await expect(page.locator(".clerk-user-button")).toHaveText("Test User");
  await expectStays(page, () => expect(passRequests).toEqual([]));

  await openFromHeader(page, "/standards");
  await expect(page.getByRole("cell", { name: "No standards match these filters." })).toBeVisible();
  expect(passRequests).toHaveLength(1);
});

test("a subscriber's premium reads carry the access pass, fetched once with the session token, and no read carries the token", async ({ page }) => {
  const { passRequests, entitlementRefreshes } = await mockAuth(page);
  const sent = new Map<string, { pass: unknown; authorization: string | undefined }>();
  for (const [fn, answer] of [
    ["reference:clubs", ["Test Barbell"]],
    ["reference:clubMeets", clubMeets()],
    ["reference:standards", []],
    ["meets:list", []],
    ["meets:completed", []],
  ] as const) {
    await routeQuery(page, fn, (args, route) => {
      sent.set(fn, { pass: args.pass, authorization: route.request().headers().authorization });
      return answer;
    });
  }

  await page.goto("/club-dashboard");
  await page.getByLabel("Club").selectOption("Test Barbell");
  await expect(page.getByText("This club has no completed meets yet.")).toBeVisible();
  expect(sent.get("reference:clubs")).toEqual({ pass: "pass_test", authorization: undefined });
  expect(sent.get("reference:clubMeets")).toEqual({ pass: "pass_test", authorization: undefined });

  await openFromHeader(page, "/standards");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
  await expect.poll(() => sent.get("reference:standards")).toEqual({ pass: "pass_test", authorization: undefined });
  expect(passRequests).toEqual(["Bearer token_user_ci"]);
  expect(entitlementRefreshes).toEqual([]);

  await openFromHeader(page, "/meet-center");
  await expect.poll(() => sent.get("meets:completed")).toEqual({ pass: undefined, authorization: undefined });
});

test("a subscriber Convex has no entitlement for yet gets the pass once Convex refreshes it", async ({ page }) => {
  const { passRequests, entitlementRefreshes } = await mockAuth(page, { serverEntitled: false });
  const sent: unknown[] = [];
  await routeQuery(page, "reference:standards", (args) => {
    sent.push(args.pass);
    return [];
  });

  await page.goto("/standards");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
  await expect.poll(() => sent).toEqual(["pass_test"]);
  expect(passRequests).toEqual(["Bearer token_user_ci", "Bearer token_user_ci"]);
  expect(entitlementRefreshes).toEqual(["Bearer token_user_ci"]);
});

test("a read Convex refuses for its pass (403) fetches a fresh pass and goes again once", async ({ page }) => {
  const { server, passRequests } = await mockAuth(page);
  server.pass = "pass_old";
  const sent: unknown[] = [];
  await routeQuery(page, "reference:standards", (args) => {
    sent.push(args.pass);
    if (args.pass !== "pass_old") return [];
    server.pass = "pass_new";
    return errorAnswer("Server Error", { status: 403, error: "access pass expired" });
  });

  await page.goto("/standards");
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
  await expect.poll(() => sent).toEqual(["pass_old", "pass_new"]);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(passRequests).toHaveLength(2);
});

test("an answer store that never opens, as on WebKit 14, delays neither the gate nor the page's reads", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: { open: () => ({}) } });
  });
  const { passRequests } = await mockAuth(page);
  const sent: unknown[] = [];
  await routeQuery(page, "reference:standards", (args) => {
    sent.push(args.pass);
    return [];
  });

  await page.goto("/standards");
  await expect.poll(() => sent, { timeout: 5_000 }).toEqual(["pass_test"]);
  await expect(page.getByText("No standards match these filters.")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(passRequests).toHaveLength(1);
});

test("a slow pass keeps the data page checking, and its first read carries the pass once it arrives", async ({ page }) => {
  await page.clock.install();
  await mockAuth(page);
  const slowerThanAReadsOwnWaitMs = 4_500;
  let passRequests = 0;
  const { held: passHeld, release: releasePass } = heldAnswer();
  await routeQuery(page, ACCESS_PASS, async () => {
    passRequests += 1;
    await passHeld;
    return { pass: "pass_slow", rotatesAt: Date.now() + 24 * 60 * 60 * 1000 };
  });
  const sent: unknown[] = [];
  await routeQuery(page, "reference:standards", (args) => {
    sent.push(args.pass ?? null);
    return [];
  });

  await page.goto("/standards");
  await expect.poll(() => passRequests).toBe(1);
  await page.clock.fastForward(slowerThanAReadsOwnWaitMs);
  await expect(page.getByRole("status").filter({ hasText: "Checking your access" })).toBeAttached();
  expect(sent).toEqual([]);
  releasePass();
  await expect(page.getByRole("heading", { level: 1, name: "Standards" })).toBeVisible();
  await expect.poll(() => sent).toEqual(["pass_slow"]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a read Convex refuses again with a fresh pass shows its error instead of retrying more", async ({ page }) => {
  const { passRequests } = await mockAuth(page);
  let reads = 0;
  await routeQuery(page, "reference:standards", () => {
    reads += 1;
    return errorAnswer("Server Error", { status: 403, error: "access pass expired" });
  });

  await page.goto("/standards");
  await expect(page.getByRole("alert")).toContainText("Access pass expired");
  expect(reads).toBe(2);
  expect(passRequests).toHaveLength(2);
});
