import { expect, test, type Page } from "@playwright/test";
import { nameSuggestions, noResults, resultRow, resultsOf, resultsOfSeveral } from "./support/answers";
import { mockSubscribedUser, routeQuery } from "./support/api";
import { expectStays } from "./support/timing";
import { type Fields, wireRow } from "./support/wire";

async function routeSearch(page: Page) {
  await routeQuery(page, "results:search", (args) => {
    const query = String(args.query ?? "");
    if (!("startDate" in args)) return nameSuggestions([]);
    const exact: Record<string, string> = {
      "ann lee": "Ann Lee",
      "bo kim": "Bo Kim",
      "amelia  phillips": "Amelia Phillips",
      "john smith": "John Smith",
      "jane smith": "Jane Smith",
    };
    const stored = exact[query.toLowerCase()];
    if (stored) return resultsOf(stored, [resultRow(stored, `${stored} Open`)]);
    if (query === "Smith") {
      const names = ["Jane Smith", "John Smith"];
      return resultsOfSeveral(names, names.map((name) => resultRow(name, `${name} Open`)));
    }
    return noResults(["Ann Lee"]);
  });
}

test("searching again after Back and Forward still writes the address, and Back returns through it", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSearch(page);
  const search = async (athlete: string) => {
    const field = page.getByLabel("Athlete", { exact: true });
    await field.fill(athlete);
    await field.press("Enter");
  };

  await page.goto("/results");
  await search("Ann Lee");
  await expect(page).toHaveURL(/\/results\?athlete=Ann%20Lee$/);
  await search("Bo Kim");
  await expect(page).toHaveURL(/\/results\?athlete=Bo%20Kim$/);
  await page.goBack();
  await expect(page.getByText("Results for Ann Lee")).toBeVisible();
  await page.goForward();
  await expect(page.getByText("Results for Bo Kim")).toBeVisible();

  await search("Ann Lee");
  await expect(page.getByText("Results for Ann Lee")).toBeVisible();
  await expect(page).toHaveURL(/\/results\?athlete=Ann%20Lee$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/results\?athlete=Bo%20Kim$/);
  await expect(page.getByText("Results for Bo Kim")).toBeVisible();
});

test("the Results page follows its URL: links, the header link, searches, back and forward", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSearch(page);

  await page.goto("/results?athlete=Ann%20Lee");
  await expect(page.getByText("Results for Ann Lee")).toBeVisible();
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await expect(athleteSearch).toHaveValue("Ann Lee");

  await athleteSearch.fill("Bo Kim");
  await athleteSearch.press("Enter");
  await expect(page).toHaveURL(/\/results\?athlete=Bo%20Kim$/);
  await expect(page.getByText("Results for Bo Kim")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/results\?athlete=Ann%20Lee$/);
  await expect(page.getByText("Results for Ann Lee")).toBeVisible();
  await expect(athleteSearch).toHaveValue("Ann Lee");

  await page.goForward();
  await expect(page.getByText("Results for Bo Kim")).toBeVisible();

  await page.locator('.site-nav a[href="/results"]').dispatchEvent("click");
  await expect(page).toHaveURL(/\/results$/);
  await expect(page.getByText("Enter an athlete name to search.")).toBeVisible();
  await expect(athleteSearch).toHaveValue("");
});

test("a search matching several athletes offers them instead of merging their results", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSearch(page);

  await page.goto("/results?athlete=Smith");
  await expect(page.getByText("No athlete is named Smith exactly.", { exact: false })).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  const choices = page.getByRole("group", { name: "Matching athletes" }).getByRole("link");
  await expect(choices).toHaveText(["Jane Smith", "John Smith"]);

  await choices.filter({ hasText: "John Smith" }).click();
  await expect(page).toHaveURL(/\/results\?athlete=John%20Smith$/);
  await expect(page.getByText("Results for John Smith")).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText("John Smith Open");
});

test("a search with no results says so and offers names to try", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSearch(page);

  await page.goto("/results?athlete=zzqx");
  await expect(page.getByText("No results found for zzqx.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByRole("link", { name: "Ann Lee" }).click();
  await expect(page.getByText("Results for Ann Lee")).toBeVisible();
});

test("an exact match is headed with the athlete's name, not the search's typing", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSearch(page);

  await page.goto("/results?athlete=amelia%20%20PHILLIPS");
  await expect(page.getByText("Results for Amelia Phillips")).toBeVisible();
  await expect(page.locator(".data-status strong")).toHaveText("Amelia Phillips", { useInnerText: true });
});

for (const [path, prompt] of [
  ["/results", "Enter an athlete name to search."],
  ["/wrapped", "Enter an athlete to build their yearly recap."],
]) {
  test(`${path} with nothing asked shows its prompt without a loading skeleton`, async ({ page }) => {
    await mockSubscribedUser(page);
    await page.addInitScript(() => {
      const seen = { skeleton: false };
      (window as unknown as { __seen: typeof seen }).__seen = seen;
      new MutationObserver(() => {
        if (document.querySelector('[aria-label="Loading data"]')) seen.skeleton = true;
      }).observe(document, { childList: true, subtree: true });
    });

    await page.goto(path);
    await expect(page.getByText(prompt)).toBeVisible();
    await expectStays(page, async () => {
      expect(await page.evaluate(() => (window as unknown as { __seen: { skeleton: boolean } }).__seen.skeleton)).toBe(false);
    });
  });
}

test("a name two lifters share offers each, and a pick shows that lifter's results", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeSearch(page);
  const lifter = (field: string, overrides: Fields, args: Fields) => wireRow("results:athlete", overrides, field, args);
  const shared = { name: "Jordan Twin" };
  const older = { id: "20730", name: "Taylor Johnson", label: "Age 37 · Tennessee-Kentucky" };
  const younger = { id: "24655", name: "Taylor Johnson", label: "Age 18 · Barbell Club" };
  await routeQuery(page, "results:athlete", (args) => {
    if (args.lifter === older.id) {
      const picked = { name: "jordan twin", lifter: "30003" };
      return lifter("", {
        lifter: lifter("lifter", older, picked),
        json: JSON.stringify([resultRow("Taylor Johnson", "Kentucky Open", { lifter_id: older.id })]),
      }, picked);
    }
    return lifter("", {
      name: "Taylor Johnson",
      lifters: [
        lifter("lifters", { ...older, results: 1 }, shared),
        lifter("lifters", { ...younger, results: 2 }, shared),
      ],
      other_results: 3,
    }, shared);
  });

  await page.goto("/results?athlete=Taylor%20Johnson");
  await expect(page.getByText("Pick which Taylor Johnson you mean.")).toBeVisible();
  const choices = page.getByRole("group", { name: "Athletes with this name" });
  await expect(choices.getByRole("link")).toHaveText([
    /Age 37 · Tennessee-Kentucky · 1 Result/,
    /Age 18 · Barbell Club · 2 Results/,
    "Other Results For This Name · 3 Results",
  ]);

  await choices.getByRole("link", { name: /Age 37/ }).click();
  await expect(page).toHaveURL(/athlete=Taylor%20Johnson&lifter=20730/);
  await expect(page.getByText("Results for Taylor Johnson · Age 37 · Tennessee-Kentucky")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Kentucky Open" })).toBeVisible();
});
