import { expect, test, type Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility";
import { errorAnswer, mockAuth, routeQuery } from "./support/api";

const PREFERENCE = "meetcal:website-analytics:v1";
const blocked = (page: Page) => page.getByRole("heading", { level: 1, name: "Accounts Are for Ages 13 and Up" });
const preferences = (page: Page) => page.getByRole("button", { name: "Cookie Preferences" });
const savedChoice = (page: Page) => page.evaluate((key) => localStorage.getItem(key), PREFERENCE);
const allowAnalytics = (page: Page) =>
  page.addInitScript((key) => {
    if (sessionStorage.getItem("allowed-once")) return;
    sessionStorage.setItem("allowed-once", "yes");
    localStorage.setItem(key, "allow");
  }, PREFERENCE);

test.beforeEach(async ({ page }) => {
  await page.route("https://us.i.posthog.com/**", (route) => route.fulfill({ status: 200, body: "{}" }));
});

test("an account that belongs to a child under 13 is blocked on every page until it signs out", async ({ page }) => {
  const { setUser } = await mockAuth(page);
  await routeQuery(page, "ageGroups:mine", (_args, route) => ({
    group: route.request().headers().authorization === "Bearer token_user_ci" ? "under13" : null,
  }));
  for (const path of ["/", "/standards", "/schedule-builder"]) {
    await page.goto(path);
    await expect(blocked(page)).toBeVisible();
    await expect(page.locator("main").getByRole("heading", { level: 1 })).toHaveCount(1);
  }
  await expect(page.locator("header.site-header").getByText("Test User")).toBeVisible();
  await expectAccessible(page);

  await setUser(null);
  await expect(blocked(page)).toHaveCount(0);
  await expect(page.locator("main").getByRole("heading", { level: 1 })).toHaveCount(1);
});

test("a returning tab rechecks the account and follows a new age report", async ({ page }) => {
  await mockAuth(page);
  let group: string | null = null;
  await routeQuery(page, "ageGroups:mine", () => ({ group }));
  const first = page.waitForResponse((response) => response.request().postDataJSON()?.path === "ageGroups:mine");
  await page.goto("/features");
  await first;
  await expect(blocked(page)).toHaveCount(0);
  group = "under13";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect(blocked(page)).toBeVisible();
  group = null;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect(blocked(page)).toHaveCount(0);
});

test("the policies stay readable for a blocked account", async ({ page }) => {
  await mockAuth(page);
  const asked = page.waitForResponse((response) => response.request().postDataJSON()?.path === "ageGroups:mine");
  await routeQuery(page, "ageGroups:mine", () => ({ group: "under13" }));
  await page.goto("/privacy");
  await asked;
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
  await expect(blocked(page)).toHaveCount(0);
});

test("a teenager keeps every page, with analytics off and no way to turn them on", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("https://us.i.posthog.com/")) requests.push(request.url());
  });
  await allowAnalytics(page);
  await mockAuth(page);
  await routeQuery(page, "ageGroups:mine", () => ({ group: "13to17" }));
  await page.goto("/features");
  await expect.poll(() => savedChoice(page)).toBe("decline");
  await expect(preferences(page)).toHaveCount(0);
  await expect(blocked(page)).toHaveCount(0);
  expect(requests).toEqual([]);
});

for (const [who, answer] of [
  ["an adult", () => ({ group: null })],
  ["an account whose age group could not be read", () => errorAnswer("down")],
] as const) {
  test(`${who} keeps the site and their analytics choice`, async ({ page }) => {
    await allowAnalytics(page);
    await mockAuth(page);
    const asked = page.waitForResponse((response) => response.request().postDataJSON()?.path === "ageGroups:mine");
    const view = page.waitForRequest("https://us.i.posthog.com/i/v0/e/");
    await routeQuery(page, "ageGroups:mine", answer);
    await page.goto("/features");
    await asked;
    expect((await view).postDataJSON()).toMatchObject({ event: "$pageview" });
    await expect(preferences(page)).toHaveCount(1);
    await expect(blocked(page)).toHaveCount(0);
    expect(await savedChoice(page)).toBe("allow");
  });
}
