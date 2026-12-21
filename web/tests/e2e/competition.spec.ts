import { expect, test } from "@playwright/test";
import { errorAnswer, mockSubscribedUser, retryableResponse, routeAction, routeNarrowedTable, routeQuery, textAnswer, valueAnswer } from "./support/api";
import { openApp } from "./support/app";

test("subscribed users can filter and sort qualifying totals", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeNarrowedTable(page, "qualifyingTotals", [
        {
          qualifying_total: 210,
          event_name: "Nationals",
          gender: "Women",
          age_category: "Senior",
          weight_class: "69kg",
        },
        {
          qualifying_total: 310,
          event_name: "Nationals",
          gender: "Men",
          age_category: "Senior",
          weight_class: "88kg",
        },
        {
          qualifying_total: 195,
          event_name: "American Open",
          gender: "Women",
          age_category: "Junior",
          weight_class: "63kg",
        },
        {
          qualifying_total: 340,
          event_name: "Nationals",
          gender: "Men",
          age_category: "Senior",
          weight_class: "110+kg",
        },
        {
          qualifying_total: 330,
          event_name: "Nationals",
          gender: "Men",
          age_category: "Senior",
          weight_class: "110kg",
        },
      ]);

  await page.goto("/qualifying-totals");
  await expect(page.getByRole("heading", { level: 1, name: "Qualifying Totals" })).toBeVisible();
  await expect(page.getByLabel("Weight class").locator("option")).toHaveText([
    "All classes",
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

test("national rankings submit the expected query and rank totals descending", async ({ page }) => {
  await mockSubscribedUser(page);
  let requestedArgs: Record<string, unknown> = {};
  await routeQuery(page, "reference:nationalRankingsByYear", async (route, args) => {
    requestedArgs = args;
    await route.fulfill(
      textAnswer([
        { name: "Second Athlete", total: 240, date: null },
        { name: "First Athlete", total: 260, date: "2026-03-01" },
      ]),
    );
  });

  await page.goto("/national-rankings");
  await page.getByLabel("Federation").selectOption("USAMW");
  await page.getByLabel("Gender").selectOption("Women");
  await page.getByLabel("Age group").selectOption("Masters 40");
  await page.getByLabel("Division").selectOption("Women's Masters (40-44) 69kg");
  await page.getByLabel("Year (optional)").fill("2026");
  await page.getByRole("button", { name: "View rankings" }).click();

  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody tr").first()).toContainText("First Athlete");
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
  await routeQuery(page, "reference:nationalRankingsByYear", async (route, args) => {
    sentYears.push(args.year);
    await route.fulfill(textAnswer([{ name: "First Athlete", total: 260, date: "2026-03-01" }]));
  });

  await page.goto("/national-rankings");
  const year = page.getByLabel("Year (optional)");
  await year.fill("26");
  await page.getByRole("button", { name: "View rankings" }).click();

  await expect(page.getByRole("alert")).toHaveText("Enter a four-digit year, or leave it blank for all-time rankings.");
  await expect(year).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(sentYears).toEqual([]);

  await year.fill("2026");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "View rankings" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  expect(sentYears).toEqual(["2026"]);
});

test("WSO records omit the organization column after an organization is selected", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:wsoList", async (route) => {
    await route.fulfill(textAnswer(["California North"]));
  });
  await routeQuery(page, "reference:wsoRecords", async (route) => {
    await route.fulfill(
      textAnswer([
        {
          age_category: "Senior",
          cj_record: 189,
          gender: "Men",
          snatch_record: 158,
          total_record: 347,
          weight_class: "110+",
          wso: "California North",
          snatch_by: { name: "Ada Lift", date: "2024-03-02", location: "Oakland, CA" },
          cj_by: { name: "Standard", date: null, location: null },
          total_by: null,
        },
      ]),
    );
  });

  await page.goto("/wso-records");
  await page.getByLabel("Organization").selectOption("California North");

  await expect(page.locator("thead th")).toHaveCount(6);
  await expect(page.getByRole("columnheader", { name: "WSO" })).toHaveCount(0);
  await expect(page.locator("tbody tr").first().locator("td")).toHaveCount(6);
  await expect(page.locator("tbody")).not.toContainText("California North");
  await expect(page.locator("tbody tr").first().locator("td").nth(2)).toHaveText("110+kg");
  await expect(page.getByRole("combobox", { name: "Weight class", exact: true }).locator("option")).toHaveText(["All classes", "110+kg"]);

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
  await routeQuery(page, "reference:records", async (route) => {
    await route.fulfill(
      textAnswer([
        {
          age_category: "Senior",
          gender: "Women",
          weight_class: "77kg",
          record_type: "USAW",
          snatch_record: 130,
          cj_record: 160,
          total_record: 287,
          snatch_by: { name: "Ada Lift", date: "2025-06-01", location: "National Championships, Columbus, OH" },
          cj_by: { name: "Bo Press", date: "2024-12-07", location: null },
          total_by: { name: "Ada Lift", date: null, location: "Columbus, OH" },
        },
      ]),
    );
  });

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

const completeResult = {
  federation: "USAW",
  meet: "Test Meet",
  date: "2026-06-20",
  name: "Test Athlete",
  age: "Senior",
  body_weight: 70.5,
  snatch1: 95,
  snatch2: 100,
  snatch3: -103,
  snatch_best: 100,
  cj1: 120,
  cj2: 125,
  cj3: 0,
  cj_best: 125,
  total: 225,
  adaptive: true,
};

const completedMeet = {
  federation: "USAW",
  end_date: "2026-06-20",
  name: "Test Meet",
  start_date: "2026-06-20",
  time_zone: "America/Los_Angeles",
  venue_city: "Oakland",
  venue_name: "Test Arena",
  venue_state: "CA",
  venue_street: "100 Main St",
  venue_zip: "94612",
  status: "completed",
  venue_map_pdf_url: null,
  venue_map_apple_url: "https://maps.apple.com/?q=Test+Arena",
};

test("athlete results show every competition field except federation", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "results:search", async (route, args) => {
    const isSuggestion = !("startDate" in args);
    await route.fulfill(valueAnswer(isSuggestion
      ? { matched_name: null, suggestions: ["Test Athlete"], results: [], truncated: false }
      : { matched_name: "Test Athlete", suggestions: [], results: [completeResult, { ...completeResult, meet: "Unweighed Meet", date: "2025-01-01", body_weight: 0 }], truncated: false }));
  });
  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.fill("Te");
  await expect(page.getByRole("listbox", { name: "Athlete suggestions" })).toHaveCount(0);
  await athleteSearch.fill("Tes");
  await page.getByRole("option", { name: "Test Athlete" }).click();
  await page.getByRole("button", { name: "Search" }).click();

  await expect(page.getByRole("columnheader").first()).toHaveText("Date");
  const headers = await page.getByRole("columnheader").allTextContents();
  expect(headers).toEqual(["Date", "Meet", "Division", "Bodyweight", "S1", "S2", "S3", "Best snatch", "C&J 1", "C&J 2", "C&J 3", "Best C&J", "Total", "Adaptive"]);
  expect(headers).not.toContain("Federation");
  const weighed = page.locator("tbody tr").filter({ hasText: "Test Meet" });
  await expect(weighed).toContainText("103×");
  await expect(weighed).toContainText("Yes");
  await expect(weighed.locator("td").nth(3)).toHaveText("70.5");
  await expect(page.locator("tbody tr").filter({ hasText: "Unweighed Meet" }).locator("td").nth(3)).toHaveText("—");
});

test("meet center joins details, schedule, start list, and full results", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", (route) => route.fulfill(textAnswer([
    { ...completedMeet, status: "scheduled" },
    { ...completedMeet, name: "Later Meet", start_date: "2026-08-20", end_date: "2026-08-21", status: "registration" },
  ])));
  await routeQuery(page, "meets:completed", (route) => route.fulfill(textAnswer([
    { ...completedMeet, name: "Past Meet", start_date: "2025-05-01", end_date: "2025-05-02" },
  ])));
  await routeQuery(page, "meets:schedule", (route) => route.fulfill(textAnswer([{ date: "2026-06-20", meet: "Test Meet", platform: "Red", session_id: 1, start_time: "10:00", weigh_in_time: "08:00", weight_class: "69kg" }])));
  await routeQuery(page, "meets:athletes", (route) => route.fulfill(textAnswer([{ member_id: "1", meet: "Test Meet", name: "Test Athlete", age: 27, club: "Test Barbell", wso: "California North", gender: "Female", weight_class: "+69", entry_total: 220, adaptive: false, session_number: 1, session_platform: "Red" }])));
  await routeQuery(page, "results:byMeet", (route) => route.fulfill(textAnswer([completeResult, { ...completeResult, name: "Unweighed Athlete", total: 200, body_weight: 0 }])));
  await routeQuery(page, "results:search", (route) => route.fulfill(valueAnswer({ matched_name: "Test Athlete", suggestions: [], results: [completeResult], truncated: false })));
  await openApp(page, "/meet-center");
  const programDirectory = page.getByRole("link", { name: "Find meet prep programs in the Atlas program directory" });
  await expect(programDirectory).toHaveCount(0);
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
  await expect(page.locator(".atlas-hook")).toHaveText("Preparing for this meet? Find meet prep programs in the Atlas program directory");
  await expect(programDirectory).toHaveAttribute("href", "https://atlas.meetcal.app/programs?utm_source=meetcal&utm_medium=web_meet_page&utm_campaign=atlas_program_directory&utm_content=test-meet");
  await expect(programDirectory).toHaveAttribute("target", "_blank");
  await expect(programDirectory).toHaveAttribute("data-ph-capture-attribute-utm_medium", "web_meet_page");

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
  await expect(page.locator("tbody").getByRole("link", { name: "Test Athlete" })).toHaveAttribute("href", "/results?athlete=Test%20Athlete&membership=1");

  await page.getByRole("button", { name: "Full Results", exact: true }).click();
  await expect(page).toHaveURL(/section=results$/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Full Results", exact: true })).toHaveAttribute("aria-pressed", "true");
  const fullResults = page.locator("tbody").locator("tr");
  await expect(fullResults.filter({ hasText: "Test Athlete" }).locator("td").nth(3)).toHaveText("70.5");
  await expect(fullResults.filter({ hasText: "Unweighed Athlete" }).locator("td").nth(3)).toHaveText("—");
  await expect(page.getByRole("columnheader").filter({ hasText: /^Total$/ })).toBeVisible();
  await expect(programDirectory).toBeVisible();
  await page.getByRole("link", { name: "Test Athlete" }).click();
  await expect(page).toHaveURL(/\/results\?athlete=Test%20Athlete$/);
  await expect(page.getByText("Results for")).toBeVisible();
});

test("club and WSO dashboards expose meet performance metrics", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:clubs", (route) => route.fulfill(textAnswer(["Test Barbell"])));
  const clubMeetsAsked: unknown[] = [];
  await routeQuery(page, "reference:clubMeets", (route, args) => {
    clubMeetsAsked.push(args.club);
    return route.fulfill(
      valueAnswer({
        meets: [
          { meet: "Upcoming Meet", date: "2026-12-01", status: "upcoming", has_results: false },
          { meet: "Test Meet", date: "2026-06-12", status: "completed", has_results: true },
          { meet: "Older Meet", date: "2025-03-01", status: "completed", has_results: true },
        ],
        truncated: false,
      }),
    );
  });
  await routeQuery(page, "reference:clubAthletes", (route) => route.abort("failed"));
  await routeQuery(page, "reference:clubMeetStats", (route) => route.fulfill(valueAnswer({ total_athletes: 1, gold_medals: 1, silver_medals: 0, bronze_medals: 0, total_prs: 1, perfect_6_for_6: 0, total_weight_lifted: 225, snatch_make_rate: 67, cj_make_rate: 67, combined_make_rate: 67, athlete_results: [{ name: "Test Athlete", weight_class: "69", snatch_best: 100, cj_best: 125, total: 225, body_weight: 0, medal: "Gold", snatch_medal: "Gold", cj_medal: "Gold", total_medal: "Gold", is_pr: true, perfect_lifts: false }] })));
  await page.goto("/club-dashboard");
  await page.getByLabel("Club").selectOption("Test Barbell");
  await expect(page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).locator("option")).toHaveText(["Choose a completed meet", "Test Meet", "Older Meet"]);
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await expect(page.getByText("Gold medals")).toBeVisible();
  await expect(page.locator("tbody")).toContainText("Test Athlete");
  await expect(page.locator("tbody")).toContainText("Gold");
  await expect(page.locator("tbody")).not.toContainText("gold");
  await expect(page.locator("tbody tr").first().locator("td")).toHaveText(["Test Athlete", "69kg", "—", "100", "Gold", "125", "Gold", "225", "Gold", "Yes", "No"]);
  expect(clubMeetsAsked).toEqual(["Test Barbell"]);
  const startFree = page.getByRole("link", { name: "Start free" });
  await expect(page.locator(".atlas-hook")).toHaveText("Coaching athletes at this meet? Program their peak in Atlas. Start free");
  await expect(startFree).toHaveAttribute("href", "https://atlas.meetcal.app/start?plan=free&utm_source=meetcal&utm_medium=web_coach_view&utm_campaign=atlas_coach_free&utm_content=test-meet");
  await expect(startFree).toHaveAttribute("data-ph-capture-attribute-utm_campaign", "atlas_coach_free");

  await routeQuery(page, "meets:list", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "meets:completed", (route) => route.fulfill(textAnswer([{ ...completedMeet, name: "Older Meet", start_date: "2025-03-01", end_date: "2025-03-01" }, completedMeet])));
  const entrant = { member_id: "1", meet: "Test Meet", name: "Test Athlete", age: 27, club: "Test Barbell", wso: "California North", gender: "Female", weight_class: "69", entry_total: 220, adaptive: false, session_number: 1, session_platform: "Red" };
  await routeQuery(page, "meets:athletes", (route) => route.fulfill(textAnswer([entrant, { ...entrant, member_id: "2", name: "Other Athlete", wso: "Tennessee" }])));
  const wsoStatsAsked: unknown[] = [];
  const wsoStats = (wso_coverage: string, members: Record<string, unknown>[], athlete_results: Record<string, unknown>[]) =>
    valueAnswer({ total_athletes: members.length, gold_medals: 0, silver_medals: 0, bronze_medals: 0, total_prs: 0, perfect_6_for_6: 0, total_weight_lifted: athlete_results.length * 225, snatch_make_rate: athlete_results.length ? 67 : 0, cj_make_rate: athlete_results.length ? 67 : 0, combined_make_rate: athlete_results.length ? 67 : 0, athlete_results, meet_athletes: 2, wso_coverage, members });
  const member = { name: "Test Athlete", gender: "Female", weight_class: "69", club: "Test Barbell", entry_total: 220 };
  await routeQuery(page, "reference:wsoMeetStats", (route, args) => {
    wsoStatsAsked.push(args);
    return route.fulfill(wsoStats("full", [{ ...member, snatch_best: 100, cj_best: 125, total: 225 }], [{ name: "Test Athlete", weight_class: "69", snatch_best: 100, cj_best: 125, total: 225, body_weight: 68, medal: null, snatch_medal: null, cj_medal: null, total_medal: null, is_pr: false, perfect_lifts: false }]));
  });
  await routeQuery(page, "results:byMeet", (route) => route.abort("failed"));
  await page.goto("/wso-dashboard");
  await expect(page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).locator("option")).toHaveText(["Choose a meet", "Test Meet", "Older Meet"]);
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await expect(page.getByLabel("WSO").locator("option")).toHaveText(["Choose a WSO", "California North", "Tennessee"]);
  await page.getByLabel("WSO").selectOption("California North");
  await expect(page.getByText("WSO athletes")).toBeVisible();
  await expect(page.locator("tbody")).toContainText("225");
  await expect(page.locator("tbody")).toContainText("69kg");
  await expect(page.locator("tbody")).toContainText("Women");
  await expect(page.locator(".data-metric-grid")).toContainText("225kg");
  expect(wsoStatsAsked).toEqual([{ wso: "California North", meet: "Test Meet", pass: "pass_test" }]);
  await expect(page.getByRole("link", { name: "Start free" })).toHaveAttribute("href", "https://atlas.meetcal.app/start?plan=free&utm_source=meetcal&utm_medium=web_coach_view&utm_campaign=atlas_coach_free&utm_content=test-meet");

  const synced = { member_id: "2", meet: "Test Meet", name: "Synced Athlete", age: 30, club: "Test Barbell", wso: null, gender: "Men", weight_class: "88kg", entry_total: 250, adaptive: false, session_number: null, session_platform: null };
  await routeQuery(page, "meets:athletes", (route) => route.fulfill(textAnswer([synced])));
  await page.goto("/wso-dashboard");
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await expect(page.getByText("This meet’s start list doesn’t list athletes’ WSOs.")).toBeVisible();
  await expect(page.getByLabel("WSO")).toHaveCount(0);

  await routeQuery(page, "meets:athletes", (route) => route.fulfill(textAnswer([entrant, synced])));
  await routeQuery(page, "reference:wsoMeetStats", (route) => route.fulfill(wsoStats("partial", [{ ...member, snatch_best: null, cj_best: null, total: null }], [])));
  await page.goto("/wso-dashboard");
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Test Meet");
  await page.getByLabel("WSO").selectOption("California North");
  await expect(page.locator(".data-metric-grid")).toContainText("1+");
  await expect(page.locator(".data-metric-grid")).not.toContainText("0.0%");
  await expect(page.locator(".data-metric-grid")).not.toContainText("0kg");
});

const qualifyingTotal = {
  qualifying_total: 210,
  event_name: "Nationals",
  gender: "Women",
  age_category: "Senior",
  weight_class: "69kg",
};

test("throttled and overloaded API responses are retried after Retry-After", async ({ page }) => {
  await mockSubscribedUser(page);
  const statuses: number[] = [];
  await routeQuery(page, "reference:qualifyingTotals", async (route) => {
    if (statuses.length === 0) {
      statuses.push(429);
      await route.fulfill(retryableResponse(429, "1"));
    } else if (statuses.length === 1) {
      statuses.push(503);
      await route.fulfill(retryableResponse(503));
    } else {
      statuses.push(200);
      await route.fulfill(textAnswer([qualifyingTotal]));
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
  await routeQuery(page, "reference:qualifyingTotals", async (route) => {
    requests += 1;
    await route.fulfill(retryableResponse(429, "0"));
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
  await routeQuery(page, "results:search", async (route, args) => {
    const query = String(args.query ?? "");
    queries.push(query);
    await route.fulfill(valueAnswer({ matched_name: null, suggestions: [query], results: [], truncated: false }));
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
  let releaseSlowSearch = () => {};
  const slowSearchReleased = new Promise<void>((resolve) => {
    releaseSlowSearch = resolve;
  });
  let slowSearchFulfilled: Promise<void> | undefined;
  await routeQuery(page, "results:search", async (route, args) => {
    const query = args.query;
    if (query === "Ann") {
      slowSearchFulfilled = slowSearchReleased.then(() =>
        route.fulfill(valueAnswer({ matched_name: null, suggestions: ["Ann Stale"], results: [], truncated: false })),
      );
      return;
    }
    await route.fulfill(valueAnswer({ matched_name: null, suggestions: ["Bob Current"], results: [], truncated: false }));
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
  await expect.poll(() => slowSearchFulfilled !== undefined).toBe(true);
  await slowSearchFulfilled;
  await page.waitForTimeout(100);
  await expect(page.getByRole("option", { name: "Ann Stale" })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "Bob Current" })).toBeVisible();
});

test("the athlete search is a keyboard-operable combobox", async ({ page }) => {
  await mockSubscribedUser(page);
  const searches: Array<Record<string, unknown>> = [];
  await routeQuery(page, "results:search", async (route, args) => {
    searches.push(args);
    await route.fulfill(valueAnswer("startDate" in args
      ? { matched_name: String(args.query), suggestions: [], results: [completeResult], truncated: false }
      : { matched_name: null, suggestions: ["Test Athlete", "Tess Lifter"], results: [], truncated: false }));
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
  await mockSubscribedUser(page);
  await routeQuery(page, "results:search", async (route, args) => {
    await route.fulfill(valueAnswer("startDate" in args
      ? { matched_name: String(args.query), suggestions: [], results: [completeResult], truncated: false }
      : { matched_name: null, suggestions: ["Test Athlete"], results: [], truncated: false }));
  });
  await page.goto("/results");
  const athlete = page.getByRole("combobox", { name: "Athlete" });
  await athlete.fill("Test Athlete");
  await athlete.press("Enter");
  await expect(page.getByText("Results for")).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.getByRole("listbox", { name: "Athlete suggestions" })).toBeHidden();
  await expect(page.locator(".athlete-suggestions")).toBeHidden();
});

test("a failed suggestion search says so instead of showing no matches", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "results:search", (route) => route.fulfill(errorAnswer("boom")));
  await page.goto("/results");
  await page.getByRole("combobox", { name: "Athlete" }).fill("Tes");
  await expect(page.locator(".athlete-suggestions")).toContainText("Couldn’t load athlete suggestions");
  await expect(page.getByText("No matching athletes")).toHaveCount(0);
});

test("the meet search is a keyboard-operable combobox", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", (route) => route.fulfill(textAnswer([completedMeet])));
  await routeQuery(page, "meets:completed", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "meets:schedule", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "meets:athletesSessions", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "results:byMeet", (route) => route.fulfill(textAnswer([])));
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
  await routeQuery(page, "meets:list", (route) => route.fulfill(textAnswer([completedMeet])));
  await routeQuery(page, "meets:completed", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "meets:schedule", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "meets:athletesSessions", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "results:byMeet", (route) => route.fulfill(textAnswer([])));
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
  await routeQuery(page, "reference:standards", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "reference:nationalRankings", (route) => route.fulfill(textAnswer([])));
  await routeQuery(page, "reference:nationalRankingsByYear", (route) => route.fulfill(textAnswer([])));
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

const eliteRow = (name: string, group: string, age: number, score: number, extra: Record<string, unknown> = {}) => ({
  name,
  date: "2025-10-19",
  meet: "2025 Carolina WSO Championships",
  division: "Open Women's 86kg",
  gender: "Women",
  group,
  age,
  body_weight: 82.25,
  snatch_best: 94,
  cj_best: 125,
  total: 219,
  score,
  weight_class: "86kg",
  standard_a: 242,
  ...extra,
});

const eliteAnswer = () => {
  const empty = { men: [], women: [] };
  const harley = eliteRow("Harley Creech", "senior", 22, 90.5);
  const mahassen = eliteRow("Mahassen Paiva", "masters", 36, 283.79, { weight_class: null, standard_a: null });
  const clair = eliteRow("Clair Callahan", "junior", 18, 76.8, { division: "Junior Women's 86+kg", weight_class: "+86kg", standard_a: 237 });
  return {
    wso: "Carolina",
    from: "2025-01-01",
    to: "2025-12-31",
    members: 54,
    rankings: {
      overall: { percentA: { men: [], women: [harley] }, sinclair: empty, qpoints: empty },
      youth: { percentA: empty, sinclair: empty },
      junior: { percentA: { men: [], women: [clair] }, qpoints: empty, sinclair: empty },
      senior: { percentA: { men: [], women: [harley] }, qpoints: empty, sinclair: empty },
      masters: { qmasters: { men: [], women: [mahassen] }, percentA: empty, sinclair: { men: [], women: [{ ...mahassen, score: 251.2 }] } },
    },
  };
};

test("the WSO elite page ranks a WSO's athletes, and a list's score picker switches without asking again", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:registrationWsos", (route) => route.fulfill(valueAnswer(["Carolina", "Florida"])));
  const asked: Record<string, unknown>[] = [];
  await routeAction(page, "results:wsoElite", (route, args) => {
    asked.push(args);
    return route.fulfill(valueAnswer(eliteAnswer()));
  });
  await page.goto("/wso-elite");
  await expect(page.getByRole("heading", { name: "WSO Elite" })).toBeVisible();
  await page.getByLabel("WSO").selectOption("Carolina");
  await page.getByLabel("From").fill("2025-01-01");
  await page.getByLabel("To").fill("2025-12-31");
  await page.getByRole("button", { name: "View elite lists" }).click();

  await expect(page.getByRole("heading", { name: "Overall — % of A standard" })).toBeVisible();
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
  await routeQuery(page, "reference:registrationWsos", (route) => route.fulfill(valueAnswer(["Carolina"])));
  const asked: Record<string, unknown>[] = [];
  await routeAction(page, "results:wsoElite", (route, args) => {
    asked.push(args);
    return route.fulfill(valueAnswer(eliteAnswer()));
  });
  await page.goto("/wso-elite");
  await expect(page.getByLabel("From")).toHaveValue("2026-01-01");
  await expect(page.getByLabel("To")).toHaveValue("2026-12-31");
  await page.getByLabel("WSO").selectOption("Carolina");
  await page.getByRole("button", { name: "View elite lists" }).click();
  await expect(page).toHaveURL(/\/wso-elite\?wso=Carolina&from=2026-01-01&to=2026-12-31$/);
  await expect.poll(() => asked[0]).toEqual({ wso: "Carolina", from: "2026-01-01", to: "2026-12-31", pass: "pass_test" });
});

test("a WSO elite score the answer lacks says so, and a score the page does not know is ignored", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:registrationWsos", (route) => route.fulfill(valueAnswer(["Carolina"])));
  await routeAction(page, "results:wsoElite", (route) => {
    const answer = eliteAnswer();
    const { sinclair: _dropped, ...youthWithoutSinclair } = answer.rankings.youth;
    return route.fulfill(
      valueAnswer({
        ...answer,
        rankings: { ...answer.rankings, youth: { ...youthWithoutSinclair, robi: { men: [], women: [] } } },
      }),
    );
  });
  await page.goto("/wso-elite");
  await page.getByLabel("WSO").selectOption("Carolina");
  await page.getByRole("button", { name: "View elite lists" }).click();

  await expect(page.getByRole("heading", { name: "Youth — % of A standard" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByLabel("Youth score").selectOption("sinclair");
  await expect(page.getByRole("heading", { name: "Youth — Sinclair" })).toBeVisible();
  await expect(page.getByText("This score isn’t available for this list right now.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Overall — % of A standard" })).toBeVisible();
});

test("Show More announces the row count, and its last click moves focus to the first row it added", async ({ page }) => {
  await mockSubscribedUser(page);
  const rankings = Array.from({ length: 150 }, (_, index) => ({
    meet: "World Championships",
    ranking: index + 1,
    name: `Athlete ${String(index + 1).padStart(3, "0")}`,
    weight_class: "88kg",
    total: 400 - index,
    percent_a: 100,
    gender: "Men",
    age_category: "Senior",
  }));
  await routeQuery(page, "reference:intlRankings", (route) => route.fulfill(textAnswer(rankings)));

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
