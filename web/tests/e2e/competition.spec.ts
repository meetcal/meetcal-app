import { expect, test } from "@playwright/test";
import {
  clubMeets,
  eliteLists,
  entrantRow,
  meetRow,
  nameSuggestions,
  recordRow,
  resultRow,
  resultsOf,
  scheduleRow,
} from "./support/answers";
import {
  errorAnswer,
  malformedAnswer,
  mockSubscribedUser,
  retryableResponse,
  routeAction,
  routeNarrowedTable,
  routeQuery,
} from "./support/api";
import { openApp } from "./support/app";
import { expectStays, heldAnswer } from "./support/timing";
import { type Fields, isFields, wireRow } from "./support/wire";

const SUGGESTION_DEBOUNCE_MS = 250;

test("subscribed users can filter and sort qualifying totals", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeNarrowedTable(page, "qualifyingTotals", [
    wireRow("reference:qualifyingTotals", { event_name: "Nationals", gender: "Women", age_category: "Senior", weight_class: "69kg", qualifying_total: 210 }),
    wireRow("reference:qualifyingTotals", { event_name: "Nationals", gender: "Men", age_category: "Senior", weight_class: "88kg", qualifying_total: 310 }),
    wireRow("reference:qualifyingTotals", { event_name: "American Open", gender: "Women", age_category: "Junior", weight_class: "63kg", qualifying_total: 195 }),
    wireRow("reference:qualifyingTotals", { event_name: "Nationals", gender: "Men", age_category: "Senior", weight_class: "110+kg", qualifying_total: 340 }),
    wireRow("reference:qualifyingTotals", { event_name: "Nationals", gender: "Men", age_category: "Senior", weight_class: "110kg", qualifying_total: 330 }),
  ]);

  await page.goto("/qualifying-totals");
  await expect(page.getByRole("heading", { level: 1, name: "Qualifying Totals" })).toBeVisible();
  await expect(page.getByLabel("Weight Class").locator("option")).toHaveText([
    "All Classes",
    "63kg",
    "69kg",
    "88kg",
    "110kg",
    "110+kg",
  ]);
  await page.getByLabel("Gender").selectOption("Women");
  await expect(page).toHaveURL(/\/qualifying-totals\?gender=Women$/);
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody")).not.toContainText("88kg");

  await page.getByLabel("Sort").selectOption("total_desc");
  await expect(page.locator("tbody tr").first()).toContainText("210");
  await expect(page.locator("tbody tr").last()).toContainText("195");
});

test("national rankings submit the expected query and show the server's ranks in its order", async ({ page }) => {
  await mockSubscribedUser(page);
  let requestedArgs: Record<string, unknown> = {};
  await routeQuery(page, "reference:nationalRankingsByYear", (args) => {
    requestedArgs = args;
    const ranked = (rank: number, name: string, total: number) =>
      wireRow("reference:nationalRankingsByYear", { rank, name, total });
    return [ranked(1, "First Athlete", 260), ranked(1, "Tied Athlete", 260), ranked(3, "Third Athlete", 240)];
  });

  await page.goto("/national-rankings");
  await page.getByLabel("Federation").selectOption("USAMW");
  await page.getByLabel("Gender").selectOption("Women");
  await page.getByLabel("Age Group").selectOption("Masters 40");
  await page.getByLabel("Division").selectOption("Women's Masters (40-44) 69kg");
  await page.getByLabel("Year (Optional)").fill("2026");
  await page.getByRole("button", { name: "View Rankings" }).click();

  await expect(page.locator("tbody tr td:first-child")).toHaveText(["1", "1", "3"]);
  await expect(page.locator("tbody tr").first()).toContainText("First Athlete");
  await expect(page.locator("tbody tr").last()).toContainText("Third Athlete");
  expect(requestedArgs).toEqual({
    federation: "USAMW",
    ageCategory: "Women's Masters (40-44) 69kg",
    year: "2026",
    pass: "pass_test",
  });
});

test("national rankings ask for a four-digit year before sending anything", async ({ page }) => {
  await mockSubscribedUser(page);
  const sentYears: unknown[] = [];
  await routeQuery(page, "reference:nationalRankingsByYear", (args) => {
    sentYears.push(args.year);
    return [wireRow("reference:nationalRankingsByYear")];
  });

  await page.goto("/national-rankings");
  const year = page.getByLabel("Year (Optional)");
  await year.fill("26");
  await page.getByRole("button", { name: "View Rankings" }).click();

  await expect(page.getByRole("alert")).toHaveText("Enter a four-digit year, or leave it blank for all-time rankings.");
  await expect(year).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Try Again" })).toHaveCount(0);
  expect(sentYears).toEqual([]);

  await year.fill("2026");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "View Rankings" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  expect(sentYears).toEqual(["2026"]);
});

test("WSO records omit the organization column after an organization is selected", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:wsoList", () => ["California North"]);
  await routeQuery(page, "reference:wsoRecords", () => [
    wireRow("reference:wsoRecords", {
      gender: "Men",
      weight_class: "110+",
      wso: "California North",
      snatch_record: 158,
      snatch_by: { name: "Ada Lift", date: "2024-03-02", location: "Oakland, CA" },
      cj_by: { name: "Standard", date: null, location: null },
      total_by: null,
    }),
  ]);

  await page.goto("/wso-records");
  await page.getByLabel("Organization").selectOption("California North");

  await expect(page.locator("thead th")).toHaveCount(6);
  await expect(page.getByRole("columnheader", { name: "WSO" })).toHaveCount(0);
  await expect(page.locator("tbody tr").first().locator("td")).toHaveCount(6);
  await expect(page.locator("tbody")).not.toContainText("California North");
  await expect(page.locator("tbody tr").first().locator("td").nth(2)).toHaveText("110+kg");
  await expect(page.getByRole("combobox", { name: "Weight Class", exact: true }).locator("option")).toHaveText(["All Classes", "110+kg"]);

  const [snatch, cleanAndJerk, total] = await page.locator("tbody tr").first().locator("td.record-lift").all();
  await expect(snatch.locator(".record-value")).toHaveText("158");
  await expect(snatch.locator(".record-holder")).toHaveText("Ada Lift");
  await expect(snatch.locator(".record-holder-detail")).toHaveText("March 2, 2024 · Oakland, CA");
  await expect(cleanAndJerk.locator(".record-holder")).toHaveText("Standard");
  await expect(cleanAndJerk.locator(".record-holder-detail")).toHaveCount(0);
  await expect(total.locator(".record-holder")).toHaveCount(0);
});

test("records show who set each lift, when and where", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:records", () => [
    recordRow({
      snatch_record: 130,
      snatch_by: { name: "Ada Lift", date: "2025-06-01", location: "National Championships, Columbus, OH" },
      cj_by: { name: "Bo Press", date: "2024-12-07", location: null },
      total_by: { name: "Ada Lift", date: null, location: "Columbus, OH" },
    }),
  ]);

  await page.goto("/records");
  const row = page.locator("tbody tr").first();
  await expect(row.locator("td")).toHaveCount(7);
  await expect(row.locator("td.record-lift")).toHaveCount(3);
  const [snatch, cleanAndJerk, total] = await row.locator("td.record-lift").all();
  await expect(snatch).toContainText("130");
  await expect(snatch.locator(".record-holder")).toHaveText("Ada Lift");
  await expect(snatch.locator(".record-holder-detail")).toHaveText("June 1, 2025 · National Championships, Columbus, OH");
  await expect(cleanAndJerk.locator(".record-holder-detail")).toHaveText("December 7, 2024");
  await expect(total.locator(".record-holder-detail")).toHaveText("Columbus, OH");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => document.documentElement.clientWidth + 1),
  );
});

const completeResult = resultRow("Test Athlete", "Test Meet", { body_weight: 70.5, snatch3: -103, adaptive: true });

const completedMeet = meetRow("Test Meet", { start_date: "2026-06-20", end_date: "2026-06-20", venue_name: "Test Arena" });

test("athlete results show every competition field except federation", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "results:search", (args) =>
    "startDate" in args
      ? resultsOf("Test Athlete", [completeResult, { ...completeResult, meet: "Unweighed Meet", date: "2025-01-01", body_weight: 0 }])
      : nameSuggestions(["Test Athlete"]),
  );
  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.fill("Te");
  await expect(page.getByRole("listbox", { name: "Athlete suggestions" })).toHaveCount(0);
  await athleteSearch.fill("Tes");
  await page.getByRole("option", { name: "Test Athlete" }).click();
  await page.getByRole("button", { name: "Search" }).click();

  await expect(page.getByRole("columnheader").first()).toHaveText("Date");
  const headers = await page.getByRole("columnheader").allTextContents();
  expect(headers).toEqual(["Date", "Meet", "Division", "Bodyweight", "S1", "S2", "S3", "Best Snatch", "C&J 1", "C&J 2", "C&J 3", "Best C&J", "Total", "Adaptive"]);
  expect(headers).not.toContain("Federation");
  const weighed = page.locator("tbody tr").filter({ hasText: "Test Meet" });
  await expect(weighed).toContainText("103×");
  await expect(weighed).toContainText("Yes");
  await expect(weighed.locator("td").nth(3)).toHaveText("70.5");
  await expect(page.locator("tbody tr").filter({ hasText: "Unweighed Meet" }).locator("td").nth(3)).toHaveText("—");
});

test("meet center joins details, schedule, start list, and full results", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => [
    { ...completedMeet, status: "scheduled" },
    { ...completedMeet, name: "Later Meet", start_date: "2026-08-20", end_date: "2026-08-21", status: "registration" },
  ]);
  await routeQuery(page, "meets:completed", () => [
    { ...completedMeet, name: "Past Meet", start_date: "2025-05-01", end_date: "2025-05-02" },
  ]);
  await routeQuery(page, "meets:schedule", () => [
    scheduleRow("Test Meet", { date: "2026-06-20", start_time: "10:00:00", weigh_in_time: "08:00:00" }),
  ]);
  await routeQuery(page, "meets:athletes", () => [entrantRow("Test Meet", "Test Athlete", { member_id: "1", weight_class: "+69" })]);
  await routeQuery(page, "results:byMeet", () => [completeResult, { ...completeResult, name: "Unweighed Athlete", total: 200, body_weight: 0 }]);
  const requests: Fields[] = [];
  await routeQuery(page, "results:athlete", ({ name, membership, lifter }) => {
    requests.push({ name, membership, lifter });
    const registration = membership === "1";
    const id = registration ? "30003" : completeResult.lifter_id;
    const label = registration ? "Age 16 · Florida" : "Age 37 · Carolina";
    const meet = registration ? "Junior Open" : "Senior Open";
    const picked = { name: "jordan twin", lifter: "30003" };
    return wireRow("results:athlete", {
      lifter: wireRow("results:athlete", { id, name: "Test Athlete", label }, "lifter", picked),
      json: JSON.stringify([{ ...completeResult, lifter_id: id, meet }]),
    }, "", picked);
  });
  const searches: Fields[] = [];
  await routeQuery(page, "results:search", (args) => {
    searches.push(args);
    return nameSuggestions([]);
  });
  await openApp(page, "/meet-center");
  const meetHook = page.locator(".atlas-hook").getByRole("link", { name: "Start Free" });
  await expect(meetHook).toHaveCount(0);
  const meetSearch = page.locator("#meet-search-input");
  await meetSearch.fill("me");
  await expect(page.getByRole("listbox", { name: "Meet suggestions" })).toHaveCount(0);
  await meetSearch.fill("mee");
  await expect(page.getByRole("option")).toHaveText(["Later Meet", "Test Meet", "Past Meet"]);
  await page.getByRole("option", { name: "Test Meet" }).click();

  await expect(page.getByText("scheduled", { exact: true })).toBeVisible();
  await expect(page.getByText("Test Arena", { exact: false })).toBeVisible();
  await expect(page.getByText(/June 20, 2026.*June 20, 2026/)).toBeVisible();
  const tabs = page.getByRole("group", { name: "Meet data" }).getByRole("button");
  await expect(tabs).toHaveText(["Schedule", "Start List", "Full Results"]);
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("tbody")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText("June 20, 2026");
  await expect(page.locator("tbody")).toContainText("8:00 AM");
  await expect(page.locator("tbody")).toContainText("10:00 AM");
  await expect(page.locator(".atlas-hook")).toHaveText("Coaching athletes for this meet? Plan their meet prep in Atlas. Start Free");
  await expect(meetHook).toHaveAttribute("href", "https://atlas.meetcal.app/start?plan=free&utm_source=meetcal&utm_medium=web_meet_page&utm_campaign=atlas_meet_coach_free&utm_content=test-meet");
  await expect(meetHook).toHaveAttribute("target", "_blank");

  await page.getByRole("button", { name: "Start List", exact: true }).click();
  await expect(page).toHaveURL(/\/meet-center\?meet=Test%20Meet&section=start-list$/);
  await expect(page.getByRole("button", { name: "Start List", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: "Start List" })).toContainText("Test Athlete");
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.locator("tbody")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText("Test Athlete");
  await expect(page.locator("tbody")).toContainText("69+kg");
  await expect(page.locator("tbody")).toContainText("Women");
  await expect(page.locator("tbody")).not.toContainText("Female");
  const registration = page.locator("tbody").getByRole("link", { name: "Test Athlete" });
  await expect(registration).toHaveAttribute("href", "/results?athlete=Test%20Athlete&membership=1");
  await registration.click();
  await expect(page.getByText("Results for Test Athlete · Age 16 · Florida")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Junior Open" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Senior Open" })).toHaveCount(0);
  await page.goBack();

  await page.getByRole("button", { name: "Full Results", exact: true }).click();
  await expect(page).toHaveURL(/section=results$/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Full Results", exact: true })).toHaveAttribute("aria-pressed", "true");
  const fullResults = page.locator("tbody").locator("tr");
  await expect(fullResults.filter({ hasText: "Test Athlete" }).locator("td").nth(3)).toHaveText("70.5");
  await expect(fullResults.filter({ hasText: "Unweighed Athlete" }).locator("td").nth(3)).toHaveText("—");
  await expect(page.getByRole("columnheader").filter({ hasText: /^Total$/ })).toBeVisible();
  await expect(meetHook).toBeVisible();
  await page.getByRole("link", { name: "Test Athlete" }).click();
  await expect(page).toHaveURL(new RegExp(`/results\\?athlete=Test%20Athlete&lifter=${completeResult.lifter_id}$`));
  await expect(page.getByText("Results for Test Athlete · Age 37 · Carolina")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Senior Open" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Junior Open" })).toHaveCount(0);
  expect(requests).toEqual([
    { name: "Test Athlete", membership: "1" },
    { name: "Test Athlete", lifter: completeResult.lifter_id },
  ]);
  expect(searches).toEqual([]);
});

test("club and WSO dashboards expose meet performance metrics", async ({ page }) => {
  await mockSubscribedUser(page);
  const testLift = { name: "Test Athlete", weight_class: "69", snatch_best: 100, cj_best: 125, total: 225 };
  await routeQuery(page, "reference:clubs", () => ["Test Barbell"]);
  const clubMeetsAsked: unknown[] = [];
  await routeQuery(page, "reference:clubMeets", (args) => {
    clubMeetsAsked.push(args.club);
    return clubMeets(
      { meet: "Upcoming Meet", date: "2026-12-01", status: "upcoming", has_results: false },
      { meet: "Test Meet", date: "2026-06-12", status: "completed", has_results: true },
      { meet: "Older Meet", date: "2025-03-01", status: "completed", has_results: true },
    );
  });
  await routeQuery(page, "reference:clubMeetStats", () =>
    wireRow("reference:clubMeetStats", {
      athlete_results: [wireRow("reference:clubMeetStats", { ...testLift, body_weight: 0, medal: "Gold", snatch_medal: "Gold", cj_medal: "Gold", total_medal: "Gold" }, "athlete_results")],
    }),
  );
  await page.goto("/club-dashboard");
  await page.getByLabel("Club").selectOption("Test Barbell");
  await expect(page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).locator("option")).toHaveText(["Choose a Completed Meet", "Test Meet", "Older Meet"]);
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await expect(page.getByText("Gold Medals")).toBeVisible();
  await expect(page.locator("tbody")).toContainText("Test Athlete");
  await expect(page.locator("tbody")).toContainText("Gold");
  await expect(page.locator("tbody")).not.toContainText("gold");
  await expect(page.locator("tbody tr").first().locator("td")).toHaveText(["Test Athlete", "69kg", "—", "100", "Gold", "125", "Gold", "225", "Gold", "Yes", "No"]);
  expect(clubMeetsAsked).toEqual(["Test Barbell"]);
  const startFree = page.getByRole("link", { name: "Start Free" });
  await expect(page.locator(".atlas-hook")).toHaveText("Coaching athletes at this meet? Program their peak in Atlas. Start Free");
  await expect(startFree).toHaveAttribute("href", "https://atlas.meetcal.app/start?plan=free&utm_source=meetcal&utm_medium=web_coach_view&utm_campaign=atlas_coach_free&utm_content=test-meet");

  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:completed", () => [{ ...completedMeet, name: "Older Meet", start_date: "2025-03-01", end_date: "2025-03-01" }, completedMeet]);
  const entrant = entrantRow("Test Meet", "Test Athlete", { member_id: "1", wso: "California North" });
  await routeQuery(page, "meets:athletes", () => [entrant, { ...entrant, member_id: "2", name: "Other Athlete", wso: "Tennessee" }]);
  const wsoStatsAsked: unknown[] = [];
  const wsoStats = (overrides: Fields) => wireRow("reference:wsoMeetStats", overrides);
  const member = wireRow("reference:wsoMeetStats", testLift, "members");
  await routeQuery(page, "reference:wsoMeetStats", (args) => {
    wsoStatsAsked.push(args);
    return wsoStats({
      wso_coverage: "full",
      total_weight_lifted: 225,
      members: [member],
      athlete_results: [wireRow("reference:wsoMeetStats", testLift, "athlete_results")],
    });
  });
  await routeQuery(page, "results:byMeet", (_args, route) => route.abort("failed"));
  await page.goto("/wso-dashboard");
  await expect(page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).locator("option")).toHaveText(["Choose a Meet", "Test Meet", "Older Meet"]);
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await expect(page.getByLabel("WSO").locator("option")).toHaveText(["Choose a WSO", "California North", "Tennessee"]);
  await page.getByLabel("WSO").selectOption("California North");
  await expect(page.getByText("WSO Athletes")).toBeVisible();
  await expect(page.locator("tbody")).toContainText("225");
  await expect(page.locator("tbody")).toContainText("69kg");
  await expect(page.locator("tbody")).toContainText("Women");
  await expect(page.locator(".data-metric-grid")).toContainText("225kg");
  expect(wsoStatsAsked).toEqual([{ wso: "California North", meet: "Test Meet", pass: "pass_test" }]);
  await expect(page.getByRole("link", { name: "Start Free" })).toHaveAttribute("href", "https://atlas.meetcal.app/start?plan=free&utm_source=meetcal&utm_medium=web_coach_view&utm_campaign=atlas_coach_free&utm_content=test-meet");

  const synced = entrantRow("Test Meet", "Synced Athlete", { member_id: "2", wso: null, gender: "Men", session_number: null, session_platform: null });
  await routeQuery(page, "meets:athletes", () => [synced]);
  await page.goto("/wso-dashboard");
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await expect(page.getByText("This meet’s start list doesn’t list athletes’ WSOs.")).toBeVisible();
  await expect(page.getByLabel("WSO")).toHaveCount(0);

  await routeQuery(page, "meets:athletes", () => [entrant, synced]);
  await routeQuery(page, "reference:wsoMeetStats", () =>
    wsoStats({
      wso_coverage: "partial",
      total_athletes: 1,
      total_weight_lifted: 0,
      snatch_make_rate: 0,
      cj_make_rate: 0,
      combined_make_rate: 0,
      snatch_attempts: 0,
      cj_attempts: 0,
      athlete_results: [],
      members: [{ ...member, snatch_best: null, cj_best: null, total: null }],
    }),
  );
  await page.goto("/wso-dashboard");
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await page.getByLabel("WSO").selectOption("California North");
  await expect(page.locator(".data-metric-grid")).toContainText("1+");
  await expect(page.locator(".data-metric-grid")).not.toContainText("0.0%");
  await expect(page.locator(".data-metric-grid")).not.toContainText("0kg");
});

const qualifyingTotal = wireRow("reference:qualifyingTotals", { event_name: "Nationals" });

test("throttled and overloaded API responses are retried after Retry-After", async ({ page }) => {
  await mockSubscribedUser(page);
  const statuses: number[] = [];
  await routeQuery(page, "reference:qualifyingTotals", () => {
    if (statuses.length === 0) {
      statuses.push(429);
      return retryableResponse(429, "1");
    } else if (statuses.length === 1) {
      statuses.push(503);
      return retryableResponse(503);
    } else {
      statuses.push(200);
      return [qualifyingTotal];
    }
  });

  await page.goto("/qualifying-totals");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("Nationals");
  expect(statuses).toEqual([429, 503, 200]);
});

test("persistent rate limiting explains the failure after two retries", async ({ page }) => {
  await mockSubscribedUser(page);
  let requests = 0;
  await routeQuery(page, "reference:qualifyingTotals", () => {
    requests += 1;
    return retryableResponse(429, "0");
  });

  await page.goto("/qualifying-totals");
  await expect(
    page.getByText("Could not load qualifying totals: Too many requests right now; please try again in a moment"),
  ).toBeVisible();
  expect(requests).toBe(3);
});

test("athlete autocomplete waits for typing to pause before searching", async ({ page }) => {
  await mockSubscribedUser(page);
  const queries: string[] = [];
  await routeQuery(page, "results:search", (args) => {
    const query = String(args.query ?? "");
    queries.push(query);
    return nameSuggestions([query]);
  });

  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.pressSequentially("Test Athlete", { delay: 20 });
  await expect(page.getByRole("option", { name: "Test Athlete" })).toBeVisible();

  expect(queries.length).toBeGreaterThanOrEqual(1);
  expect(queries.length).toBeLessThanOrEqual(2);
  expect(queries.at(-1)).toBe("Test Athlete");
});

test("a slow earlier athlete search cannot replace newer suggestions", async ({ page }) => {
  await mockSubscribedUser(page);
  const { held: slowSearchHeld, release: releaseSlowSearch } = heldAnswer();
  await routeQuery(page, "results:search", async (args) => {
    if (args.query !== "Ann") return nameSuggestions(["Bob Current"]);
    await slowSearchHeld;
    return nameSuggestions(["Ann Stale"]);
  });

  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  const slowRequest = page.waitForRequest(
    (request) => request.method() === "POST" && request.postDataJSON()?.args?.query === "Ann",
  );
  await athleteSearch.fill("Ann");
  await slowRequest;
  await athleteSearch.fill("Bob");
  await expect(page.getByRole("option", { name: "Bob Current" })).toBeVisible();

  releaseSlowSearch();
  await expectStays(page, async () => {
    await expect(page.getByRole("option", { name: "Ann Stale" })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Bob Current" })).toBeVisible();
  });
});

test("the athlete search is a keyboard-operable combobox", async ({ page }) => {
  await mockSubscribedUser(page);
  const searches: Array<Record<string, unknown>> = [];
  await routeQuery(page, "results:search", (args) => {
    searches.push(args);
    return "startDate" in args
      ? resultsOf(String(args.query), [completeResult])
      : nameSuggestions(["Test Athlete", "Tess Lifter"]);
  });
  await page.goto("/results");
  const athlete = page.getByRole("combobox", { name: "Athlete" });
  await expect(athlete).toHaveAttribute("aria-expanded", "false");
  await athlete.fill("Tes");
  const listbox = page.getByRole("listbox", { name: "Athlete suggestions" });
  await expect(listbox.getByRole("option")).toHaveText(["Test Athlete", "Tess Lifter"]);
  await expect(athlete).toHaveAttribute("aria-expanded", "true");
  await expect(athlete).toHaveAttribute("aria-controls", (await listbox.getAttribute("id"))!);
  await expect(page.getByRole("status").filter({ hasText: "2 suggestions" })).toBeAttached();

  await athlete.press("ArrowDown");
  await athlete.press("ArrowDown");
  const second = listbox.getByRole("option", { name: "Tess Lifter" });
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(athlete).toHaveAttribute("aria-activedescendant", (await second.getAttribute("id"))!);
  await athlete.press("ArrowUp");
  await expect(listbox.getByRole("option", { name: "Test Athlete" })).toHaveAttribute("aria-selected", "true");
  await expect(athlete).toBeFocused();

  await athlete.press("Escape");
  await expect(listbox).toBeHidden();
  await expect(athlete).toHaveValue("Tes");

  await athlete.press("ArrowDown");
  await expect(listbox.getByRole("option", { name: "Test Athlete" })).toHaveAttribute("aria-selected", "true");
  await athlete.press("Enter");
  await expect(athlete).toHaveValue("Test Athlete");
  await expect(listbox).toBeHidden();
  expect(searches.filter((args) => "startDate" in args)).toHaveLength(0);

  await athlete.press("Enter");
  await expect(page.getByText("Results for")).toBeVisible();
  expect(searches.filter((args) => "startDate" in args)).toHaveLength(1);
});

test("submitting the athlete search closes its suggestions for good", async ({ page }) => {
  await page.clock.install();
  await mockSubscribedUser(page);
  await routeQuery(page, "results:search", (args) => {
    return "startDate" in args
      ? resultsOf(String(args.query), [completeResult])
      : nameSuggestions(["Test Athlete"]);
  });
  await page.goto("/results");
  const athlete = page.getByRole("combobox", { name: "Athlete" });
  await athlete.fill("Test Athlete");
  await athlete.press("Enter");
  await expect(page.getByText("Results for")).toBeVisible();
  await page.clock.runFor(2 * SUGGESTION_DEBOUNCE_MS);
  await expectStays(page, async () => {
    await expect(page.getByRole("listbox", { name: "Athlete suggestions" })).toBeHidden();
    await expect(page.locator(".athlete-suggestions")).toBeHidden();
  });
});

test("a failed suggestion search says so instead of showing no matches", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "results:search", () => errorAnswer("boom"));
  await page.goto("/results");
  await page.getByRole("combobox", { name: "Athlete" }).fill("Tes");
  await expect(page.locator(".athlete-suggestions")).toContainText("Couldn’t load athlete suggestions");
  await expect(page.getByText("No matching athletes")).toHaveCount(0);
});

test("the meet search is a keyboard-operable combobox", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => [completedMeet]);
  await routeQuery(page, "meets:completed", () => []);
  await routeQuery(page, "meets:schedule", () => []);
  await routeQuery(page, "meets:athletes", () => []);
  await routeQuery(page, "results:byMeet", () => []);
  await openApp(page, "/meet-center");
  const meet = page.getByRole("combobox", { name: "Meet" });
  await meet.fill("Test");
  await meet.press("ArrowDown");
  await expect(page.getByRole("option", { name: "Test Meet" })).toHaveAttribute("aria-selected", "true");
  await meet.press("Enter");
  await expect(meet).toHaveValue("Test Meet");
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toBeVisible();
});

test("tapping a suggestion picks it on touch screens", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Touch-only interaction");
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => [completedMeet]);
  await routeQuery(page, "meets:completed", () => []);
  await routeQuery(page, "meets:schedule", () => []);
  await routeQuery(page, "meets:athletes", () => []);
  await routeQuery(page, "results:byMeet", () => []);
  await openApp(page, "/meet-center");
  const meet = page.getByRole("combobox", { name: "Meet" });
  await meet.tap();
  await meet.fill("Test");
  await page.getByRole("option", { name: "Test Meet" }).tap();
  await expect(meet).toHaveValue("Test Meet");
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toBeVisible();
});

test("data page fields are at least 16px on phones, so iOS doesn't zoom", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Phone-only layout assertion");
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:standards", () => []);
  await routeQuery(page, "reference:nationalRankings", () => []);
  await routeQuery(page, "reference:nationalRankingsByYear", () => []);
  for (const path of ["/standards", "/national-rankings", "/wrapped", "/results"]) {
    await page.goto(path);
    await expect(page.locator("main input, main select").first()).toBeVisible();
    const sizes = await page.locator("main input, main select").evaluateAll((fields) =>
      fields.map((field) => [field.id || field.className, parseFloat(getComputedStyle(field).fontSize)] as const),
    );
    for (const [field, size] of sizes) {
      expect(size, `${path} ${field}`).toBeGreaterThanOrEqual(16);
    }
  }
});

const eliteRow = (overrides: Fields) => wireRow("results:wsoElite", overrides, "rankings.overall.percentA.women");

const eliteAnswer = ({ from, to }: Fields): Fields => {
  const women = (...rows: Fields[]) => ({ men: [], women: rows });
  const harley = eliteRow({ name: "Harley Creech", score: 90.5, weight_class: "86kg", standard_a: 242 });
  const mahassen = eliteRow({ name: "Mahassen Paiva", group: "masters", score: 283.79, weight_class: null, standard_a: null });
  const clair = eliteRow({ name: "Clair Callahan", group: "junior", score: 76.8, weight_class: "+86kg", standard_a: 237 });
  return {
    ...eliteLists({
      overall: { percentA: women(harley) },
      junior: { percentA: women(clair) },
      senior: { percentA: women(harley) },
      masters: { qmasters: women(mahassen), sinclair: women({ ...mahassen, score: 251.2 }) },
    }),
    from,
    to,
    members: 54,
  };
};

test("the WSO elite page ranks a WSO's athletes, and a list's score picker switches without asking again", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:registrationWsos", () => ["Carolina", "Florida"]);
  const asked: Record<string, unknown>[] = [];
  await routeAction(page, "results:wsoElite", (args) => {
    asked.push(args);
    return eliteAnswer(args);
  });
  await page.goto("/wso-elite");
  await expect(page.getByRole("heading", { name: "WSO Elite" })).toBeVisible();
  await page.getByLabel("WSO").selectOption("Carolina");
  await page.getByLabel("From").fill("2025-01-01");
  await page.getByLabel("To").fill("2025-12-31");
  await page.getByRole("button", { name: "View Elite Lists" }).click();

  await expect(page.getByRole("heading", { name: "Overall — % of A Standard" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Masters — Q-masters" })).toBeVisible();
  await expect(page.locator(".data-metric-grid")).toContainText("54");
  await expect(page.locator("tbody").first()).toContainText("Harley Creech");
  await expect(page.locator("tbody").first()).toContainText("90.5%");
  await expect(page.locator("tbody").first()).toContainText("242 (86kg)");
  await expect(page.getByRole("row", { name: /Clair Callahan/ })).toContainText("237 (86+kg)");
  await expect(page.getByText("No results in this range.").first()).toBeVisible();
  expect(asked[0]).toEqual({
    wso: "Carolina",
    from: "2025-01-01",
    to: "2025-12-31",
    pass: "pass_test",
  });
  const download = page.getByRole("link", { name: "Download CSV" });
  await expect(download).toHaveAttribute("download", "carolina-elite-2025-01-01-to-2025-12-31.csv");
  await expect(download).toHaveAttribute("href", /^data:text\/csv/);

  await page.getByLabel("Masters score").selectOption("sinclair");
  await expect(page.getByRole("heading", { name: "Masters — Sinclair" })).toBeVisible();
  await expect(page.getByText("251.20")).toBeVisible();
  expect(asked).toHaveLength(1);
});

test("WSO Elite asks for the current calendar year by default", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-11T12:00:00"));
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:registrationWsos", () => ["Carolina"]);
  const asked: Record<string, unknown>[] = [];
  await routeAction(page, "results:wsoElite", (args) => {
    asked.push(args);
    return eliteAnswer(args);
  });
  await page.goto("/wso-elite");
  await expect(page.getByLabel("From")).toHaveValue("2026-01-01");
  await expect(page.getByLabel("To")).toHaveValue("2026-12-31");
  await page.getByLabel("WSO").selectOption("Carolina");
  await page.getByRole("button", { name: "View Elite Lists" }).click();
  await expect(page).toHaveURL(/\/wso-elite\?wso=Carolina&from=2026-01-01&to=2026-12-31$/);
  await expect.poll(() => asked[0]).toEqual({ wso: "Carolina", from: "2026-01-01", to: "2026-12-31", pass: "pass_test" });
});

test("a WSO elite score the answer lacks says so, and a score the page does not know is ignored", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:registrationWsos", () => ["Carolina"]);
  await routeAction(page, "results:wsoElite", (args) => {
    const { rankings, ...answer } = eliteAnswer(args);
    const lists = isFields(rankings) ? rankings : {};
    const none = { men: [], women: [] };
    return malformedAnswer({ ...answer, rankings: { ...lists, youth: { percentA: none, robi: none } } });
  });
  await page.goto("/wso-elite");
  await page.getByLabel("WSO").selectOption("Carolina");
  await page.getByRole("button", { name: "View Elite Lists" }).click();

  await expect(page.getByRole("heading", { name: "Youth — % of A Standard" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByLabel("Youth score").selectOption("sinclair");
  await expect(page.getByRole("heading", { name: "Youth — Sinclair" })).toBeVisible();
  await expect(page.getByText("This score isn’t available for this list right now.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Overall — % of A Standard" })).toBeVisible();
});

test("Show More announces the row count, and its last click moves focus to the first row it added", async ({ page }) => {
  await mockSubscribedUser(page);
  const rankings = Array.from({ length: 150 }, (_, index) =>
    wireRow("reference:intlRankings", {
      ranking: index + 1,
      name: `Athlete ${String(index + 1).padStart(3, "0")}`,
      total: 400 - index,
    }),
  );
  await routeQuery(page, "reference:intlRankings", () => rankings);

  await page.goto("/rankings");
  const rows = page.locator("table.data-table tbody tr");
  await expect(rows).toHaveCount(100);
  await expect(page.getByRole("status").filter({ hasText: "100 of 150 rows" })).toBeVisible();

  const showMore = page.getByRole("button", { name: "Show More" });
  await showMore.focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(150);
  await expect(showMore).toHaveCount(0);
  await expect(rows.nth(100)).toBeFocused();
  await expect(rows.nth(100)).toContainText("Athlete 101");
});
