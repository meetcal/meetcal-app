import { expect, test, type Page } from "@playwright/test";
import { nameSuggestions, wrappedChoice, wrappedOf } from "./support/answers";
import { mockAuth, mockSubscribedUser, routeQuery } from "./support/api";
import { openApp } from "./support/app";
import { wireAnswer } from "./support/wire";

const TOP_MEET = "Athletic Lab Weightlifting Club 2026 March Madness Weightlifting Meet";
const recapOf = (name: string) =>
  wrappedOf(name, { makePercentage: 83.33333333333334, bestCleanJerk: 125, averageTotal: 212.5, topMeet: TOP_MEET, improvementFromFirst: 12 });

async function routeSuggestions(page: Page, names: string[] = []) {
  await routeQuery(page, "results:search", () => nameSuggestions(names));
}

async function routeWrapped(page: Page, answer: (args: Record<string, unknown>) => unknown) {
  const calls: Array<Record<string, unknown>> = [];
  await routeQuery(page, "results:wrapped", (args) => {
    calls.push(args);
    return answer(args);
  });
  return calls;
}

async function build(page: Page, athlete: string, year = "2026") {
  await page.getByRole("combobox", { name: "Athlete" }).fill(athlete);
  await page.getByLabel("Year").fill(year);
  await page.getByRole("button", { name: "Build Wrapped" }).click();
}

test("wrapped shows the server's recap for one athlete", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSuggestions(page, ["Test Athlete"]);
  const calls = await routeWrapped(page, () => recapOf("Test Athlete"));
  await openApp(page, "/wrapped");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.fill("Tes");
  await page.getByRole("option", { name: "Test Athlete" }).click();
  await page.getByLabel("Year").fill("2026");
  await page.getByRole("button", { name: "Build Wrapped" }).click();

  await expect(page.getByRole("heading", { name: "2026 Wrapped — Test Athlete" })).toBeVisible();
  const metrics = page.locator(".data-metric-grid");
  await expect(metrics).toContainText("83.3%");
  await expect(metrics).toContainText("125kg");
  await expect(metrics).toContainText("212.5kg");
  await expect(metrics).toContainText("+12kg");
  await expect(page.locator(".wrapped-top-meet")).toContainText(TOP_MEET);
  expect(calls).toEqual([{ query: "Test Athlete", year: 2026 }]);
});

test("picking one of several matching athletes asks again for that exact name", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSuggestions(page, ["Bob Smith", "Cal Smith"]);
  const calls = await routeWrapped(page, (args) =>
    args.picked
      ? recapOf(String(args.query))
      : wrappedChoice(["Ann Smith", "Dee Smith"]),
  );
  await openApp(page, "/wrapped");
  const athlete = page.getByRole("combobox", { name: "Athlete" });
  await athlete.fill("Smith");
  const listbox = page.getByRole("listbox", { name: "Athlete suggestions" });
  await expect(listbox.getByRole("option")).toHaveText(["Bob Smith", "Cal Smith"]);
  await athlete.press("Escape");
  await page.getByLabel("Year").fill("2026");
  await page.getByRole("button", { name: "Build Wrapped" }).click();

  await expect(page.locator("p.data-status")).toHaveText("Several athletes match Smith. Pick one.");
  await page.getByRole("group", { name: "Matching athletes" }).getByRole("button", { name: "Ann Smith" }).click();
  await expect(page.getByRole("heading", { name: "2026 Wrapped — Ann Smith" })).toBeVisible();
  expect(calls).toEqual([
    { query: "Smith", year: 2026 },
    { query: "Ann Smith", year: 2026, picked: true },
  ]);

  await expect(athlete).toHaveValue("Ann Smith");
  await athlete.focus();
  await athlete.press("ArrowDown");
  await expect(listbox).toBeHidden();
  await expect(page.locator(".athlete-suggestions")).toBeHidden();
  await expect(athlete).toHaveAttribute("aria-expanded", "false");
});

test("public Wrapped sends the selected WSO and age category back unchanged", async ({ page }) => {
  await mockAuth(page, { signedIn: false });
  await routeSuggestions(page);
  const selected = "Jordan Twin · Unknown WSO · Youth";
  const calls = await routeWrapped(page, (args) =>
    args.query === "Someone Else" ? recapOf("Someone Else") : wireAnswer("results:wrapped", args),
  );
  await openApp(page, "/wrapped");
  await build(page, "Jordan Twin");
  const choices = page.getByRole("group", { name: "Matching athletes" });
  await expect(choices.getByRole("button")).toHaveText([
    "Jordan Twin · Carolina · Masters",
    "Jordan Twin · Other Results",
    selected,
  ]);
  await choices.getByRole("button", { name: selected }).click();
  await expect(page.getByRole("heading", { name: "2026 Wrapped — Jordan Twin" })).toBeVisible();
  await expect(page.locator(".data-metric-grid")).toContainText("184kg");
  await expect(page.locator(".data-metric-grid")).toContainText("+34kg");
  await page.getByLabel("Year").fill("2025");
  await page.getByRole("button", { name: "Build Wrapped" }).click();
  await expect(page.locator("p.data-status")).toContainText(`No 2025 results found for ${selected}.`);
  await page.reload();
  await expect(page.locator("p.data-status")).toContainText(`No 2025 results found for ${selected}.`);
  const previous = { query: selected, year: 2025, picked: true, pickedYear: 2026 };
  expect(calls).toEqual([
    { query: "Jordan Twin", year: 2026 },
    { query: selected, year: 2026, picked: true },
    previous,
    previous,
  ]);
  await build(page, "Someone Else", "2025");
  await expect(page.getByRole("heading", { name: "2025 Wrapped — Someone Else" })).toBeVisible();
  expect(calls.at(-1)).toEqual({ query: "Someone Else", year: 2025 });
});

test("a cut list of matching athletes asks to type more of the name", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSuggestions(page);
  await routeWrapped(page, () => wrappedChoice(["Ann Lee"], true));
  await openApp(page, "/wrapped");
  await build(page, "an");
  await expect(page.locator("p.data-status")).toHaveText("Many athletes match an. Pick one, or type more of the name.");
  await expect(page.getByRole("group", { name: "Matching athletes" }).getByRole("button")).toHaveText(["Ann Lee"]);
});

test("a none answer says why there is no Wrapped", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSuggestions(page);
  await routeWrapped(page, () => ({ kind: "none", suggestions: ["Sam Smith", "Sm Lee"] }));
  await openApp(page, "/wrapped");
  await build(page, "Sm");
  await expect(page.locator(".data-status.error")).toHaveText("Could not build wrapped: No 2026 results found for Sm. Try: Sam Smith, Sm Lee.");
  await expect(page.locator(".data-metric-grid")).toHaveCount(0);
});

test("a signed-out visitor builds a Wrapped without the subscription gate or a pass", async ({ page }) => {
  const { passRequests } = await mockAuth(page, { signedIn: false });
  await routeSuggestions(page);
  const calls = await routeWrapped(page, () => recapOf("Test Athlete"));
  await openApp(page, "/wrapped");
  await expect(page.getByRole("heading", { level: 1, name: "Athlete Wrapped" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign In to Continue" })).toHaveCount(0);
  await build(page, "Test Athlete");
  await expect(page.getByRole("heading", { name: "2026 Wrapped — Test Athlete" })).toBeVisible();
  expect(calls).toEqual([{ query: "Test Athlete", year: 2026 }]);
  expect(passRequests).toEqual([]);
});
