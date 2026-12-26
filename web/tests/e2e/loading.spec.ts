import { expect, test, type Locator, type Page } from "@playwright/test";
import { clubMeets, meetRow, nameSuggestions, recordRow, resultRow, resultsOf, scheduleRow } from "./support/answers";
import { errorAnswer, mockSubscribedUser, routeQuery, unreadableAnswer } from "./support/api";
import { openApp } from "./support/app";
import { expectStays, heldAnswer, measureFor } from "./support/timing";
import { type Fields, wireRow } from "./support/wire";

const SECTION_LOADS_WITHIN_MS = 200;
const ABORTED_REQUEST = /ERR_ABORTED|cancel|NS_BINDING_ABORTED/i;

test("a meet loads only visited sections and reuses them until the meet changes", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:completed", () => [meetRow("Meet Alpha"), meetRow("Meet Bravo")]);
  const requests: string[] = [];
  for (const path of ["meets:schedule", "meets:athletes", "results:byMeet"]) {
    await routeQuery(page, path, ({ meet }) => {
      requests.push(`${meet}: ${path}`);
      return [];
    });
  }
  await openApp(page, "/meet-center?meet=Meet%20Alpha&section=start-list");
  await expect(page.getByText("No start list has been published for this meet.")).toBeVisible();
  expect(requests).toEqual(["Meet Alpha: meets:athletes"]);
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(page.getByText("No schedule has been published for this meet.")).toBeVisible();
  await page.getByRole("button", { name: "Start List", exact: true }).click();
  await expect(page.getByText("No start list has been published for this meet.")).toBeVisible();
  await page.locator("#meet-search-input").fill("Meet Bravo");
  await page.getByRole("option", { name: "Meet Bravo" }).click();
  await expect.poll(() => requests).toEqual(["Meet Alpha: meets:athletes", "Meet Alpha: meets:schedule", "Meet Bravo: meets:athletes"]);
});

test("a section starts loading on hover, focus or press, and not under a pointer that is resting, passing or was on an earlier meet's tab", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:completed", () => Array.from({ length: 8 }, (_, index) => meetRow(`Meet Alpha ${index}`)));
  const requests: string[] = [];
  for (const path of ["meets:schedule", "meets:athletes", "results:byMeet"]) {
    await routeQuery(page, path, ({ meet }) => {
      requests.push(`${meet}: ${path}`);
      return [];
    });
  }
  const startList = page.getByRole("button", { name: "Start List", exact: true });
  const fullResults = page.getByRole("button", { name: "Full Results", exact: true });
  const boxOf = async (target: Locator) => {
    const box = await target.boundingBox();
    if (!box) throw new Error("the target is not on the page");
    return box;
  };
  await openApp(page, "/meet-center?meet=Meet%20Alpha%200");
  await expect.poll(() => requests).toEqual(["Meet Alpha 0: meets:schedule"]);
  const { x, y, width, height } = await boxOf(startList);
  const tab = { x: x + width / 2, y: y + height / 2 };

  await page.locator("#meet-search-input").fill("Meet Alpha");
  await expect(page.getByRole("option")).toHaveCount(8);
  const boxes = await Promise.all((await page.getByRole("option").all()).map(boxOf));
  const chosen = boxes.findIndex((box) => box.y < tab.y && tab.y < box.y + box.height);
  await page.mouse.click(tab.x, tab.y);
  await expect(startList).toBeVisible();
  const opened = ["Meet Alpha 0: meets:schedule", `Meet Alpha ${chosen}: meets:schedule`];
  await measureFor(page, SECTION_LOADS_WITHIN_MS);
  expect(requests).toEqual(opened);

  await page.mouse.move(0, 0);
  await startList.evaluate((button) => {
    button.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    button.dispatchEvent(new PointerEvent("pointerleave"));
  });
  await measureFor(page, SECTION_LOADS_WITHIN_MS);
  expect(requests).toEqual(opened);

  await page.mouse.move(tab.x, tab.y);
  await expect.poll(() => requests.slice(2)).toEqual([`Meet Alpha ${chosen}: meets:athletes`]);
  await fullResults.focus();
  await expect.poll(() => requests.slice(3)).toEqual([`Meet Alpha ${chosen}: results:byMeet`]);

  requests.length = 0;
  await page.goBack();
  await expect(startList).toBeHidden();
  await page.goForward();
  const reopened = [`Meet Alpha ${chosen}: meets:schedule`];
  await expect.poll(() => requests).toEqual(reopened);
  await measureFor(page, SECTION_LOADS_WITHIN_MS);
  expect(requests).toEqual(reopened);

  await openApp(page, "/meet-center?meet=Meet%20Alpha%200");
  await fullResults.dispatchEvent("pointerdown");
  await expect.poll(() => requests.slice(reopened.length)).toEqual(["Meet Alpha 0: meets:schedule", "Meet Alpha 0: results:byMeet"]);
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("a new meet loads at once and never shows the previous meet's answer or a false 'not published'", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:completed", () => [meetRow("Meet Alpha"), meetRow("Meet Bravo")]);

  const { held: alphaHeld, release: releaseAlpha } = heldAnswer();
  const answer = (rows: (meetName: string) => Fields[]) => async (args: Fields) => {
    const meetName = String(args.meet);
    if (meetName === "Meet Alpha") await alphaHeld;
    return rows(meetName);
  };
  await routeQuery(page, "meets:schedule", answer((meetName) => [scheduleRow(meetName, { platform: meetName === "Meet Alpha" ? "Alpha Platform" : "Bravo Platform" })]));
  await routeQuery(page, "meets:athletes", answer(() => []));
  await routeQuery(page, "results:byMeet", answer(() => []));

  await openApp(page, "/meet-center");
  const meetSearch = page.locator("#meet-search-input");
  await meetSearch.fill("Meet Alpha");
  await page.getByRole("option", { name: "Meet Alpha" }).click();

  await expect(page.getByLabel("Loading data")).toHaveCount(1);
  await expect(page.getByText("No schedule has been published for this meet.")).toHaveCount(0);
  await page.getByRole("button", { name: "Start List", exact: true }).click();
  await expect(page.getByLabel("Loading data")).toHaveCount(1);
  await expect(page.getByText("No start list has been published for this meet.")).toHaveCount(0);
  await page.getByRole("button", { name: "Schedule", exact: true }).click();

  await meetSearch.fill("Meet Bravo");
  await page.getByRole("option", { name: "Meet Bravo" }).click();
  await expect(page.locator("tbody").first()).toContainText("Bravo Platform");
  await page.getByRole("button", { name: "Start List", exact: true }).click();
  await expect(page.getByText("No start list has been published for this meet.")).toBeVisible();
  await page.getByRole("button", { name: "Schedule", exact: true }).click();

  releaseAlpha();
  await expectStays(page, async () => {
    await expect(page.locator("tbody").first()).toContainText("Bravo Platform");
    await expect(page.getByText("Alpha Platform")).toHaveCount(0);
  });
});

test("a request a newer choice replaces is aborted in the browser, not left to finish", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:completed", () => [meetRow("Meet Alpha"), meetRow("Meet Bravo")]);
  const heldPaths: string[] = [];
  const answer = (path: string, rows: (meetName: string) => Fields[]) => (args: Fields) => {
    const meetName = String(args.meet);
    if (meetName !== "Meet Alpha") return rows(meetName);
    heldPaths.push(path);
  };
  await routeQuery(page, "meets:schedule", answer("meets:schedule", (meetName) => [scheduleRow(meetName, { platform: "Bravo Platform" })]));
  await routeQuery(page, "meets:athletes", answer("meets:athletes", () => []));
  await routeQuery(page, "results:byMeet", answer("results:byMeet", () => []));
  const aborted: string[] = [];
  page.on("requestfailed", (request) => {
    const body = request.postDataJSON() as { path?: string; args?: { meet?: string } } | null;
    if (body?.args?.meet === "Meet Alpha" && ABORTED_REQUEST.test(request.failure()?.errorText ?? "")) {
      aborted.push(String(body.path));
    }
  });

  await openApp(page, "/meet-center");
  const meetSearch = page.locator("#meet-search-input");
  await meetSearch.fill("Meet Alpha");
  await page.getByRole("option", { name: "Meet Alpha" }).click();
  await expect(page.getByLabel("Loading data")).toHaveCount(1);
  await expect.poll(() => heldPaths).toContain("meets:schedule");
  await meetSearch.fill("Meet Bravo");
  await page.getByRole("option", { name: "Meet Bravo" }).click();
  await expect(page.locator("tbody").first()).toContainText("Bravo Platform");
  await expect.poll(() => aborted).toContain("meets:schedule");
});

test("each loading skeleton has as many columns as the table that replaces it", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:completed", () => [meetRow("Meet Alpha")]);
  const { held, release } = heldAnswer();
  const hold = (answer: () => unknown) => async () => {
    await held;
    return answer();
  };
  await routeQuery(page, "meets:schedule", hold(() => []));
  await routeQuery(page, "meets:athletes", hold(() => []));
  await routeQuery(page, "results:byMeet", hold(() => []));
  await routeQuery(page, "reference:clubs", () => ["Test Barbell"]);
  await routeQuery(page, "reference:clubMeets", () => clubMeets({ meet: "Meet Alpha", status: "completed", has_results: true }));
  await routeQuery(
    page,
    "reference:clubMeetStats",
    hold(() => wireRow("reference:clubMeetStats", { total_athletes: 0, athlete_results: [] })),
  );
  const columnsOfEach = (tables: Locator) => tables.evaluateAll((all) => all.map((table) => table.querySelectorAll("thead th").length));
  const skeletons = page.locator("table.data-table-skeleton");
  const tables = page.locator("table.data-table:not(.data-table-skeleton)");

  const meetSkeletonColumns: number[] = [];
  for (const section of ["", "start-list", "results"]) {
    await page.goto(`/meet-center?meet=Meet%20Alpha${section ? `&section=${section}` : ""}`);
    await expect(skeletons).toHaveCount(1);
    meetSkeletonColumns.push(...(await columnsOfEach(skeletons)));
  }

  await page.goto("/club-dashboard");
  await page.getByLabel("Club").selectOption("Test Barbell");
  await page.locator("select").and(page.getByRole("combobox", { name: "Meet" })).selectOption("Meet Alpha");
  await expect(skeletons).toHaveCount(1);
  const clubSkeletonColumns = await columnsOfEach(skeletons);

  release();
  await expect(tables).toHaveCount(1);
  expect(clubSkeletonColumns).toEqual(await columnsOfEach(tables));

  const meetTableColumns: number[] = [];
  for (const section of ["", "start-list", "results"]) {
    await page.goto(`/meet-center?meet=Meet%20Alpha${section ? `&section=${section}` : ""}`);
    await expect(tables).toHaveCount(1);
    meetTableColumns.push(...(await columnsOfEach(tables)));
  }
  expect(meetSkeletonColumns).toEqual(meetTableColumns);
});

test("a failed load offers Try Again and loads after it", async ({ page }) => {
  await mockSubscribedUser(page);
  let requests = 0;
  await routeQuery(page, "reference:standards", () => {
    requests += 1;
    if (requests === 1) {
      return errorAnswer("Server Error");
    }
    return [wireRow("reference:standards")];
  });

  await page.goto("/standards");
  await expect(page.getByRole("alert")).toContainText("Could not load standards: MeetCal could not answer: Server Error");
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(requests).toBe(2);
});

test("a load that failed offline explains it plainly and loads again on reconnecting", async ({ page }) => {
  await mockSubscribedUser(page);
  let online = false;
  await routeQuery(page, "reference:records", async (_args, route) => {
    if (!online) {
      await route.abort("internetdisconnected");
      return;
    }
    return [recordRow()];
  });

  await page.goto("/records");
  await expect(page.getByRole("alert")).toContainText("Could not load records: MeetCal couldn't be reached");
  await expect(page.getByRole("alert")).not.toContainText("reference:records");

  online = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator("tbody tr")).toHaveCount(1);
});

test("a request that never answers times out with a clear error", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "The 20 s timeout is the same in every browser.");
  await page.clock.install();
  await mockSubscribedUser(page);
  let reads = 0;
  await routeQuery(page, "reference:standards", () => {
    reads += 1;
  });

  await page.goto("/standards");
  await expect.poll(() => reads).toBe(1);
  await page.clock.fastForward(20_000);
  await expect(page.getByRole("alert")).toContainText("MeetCal took too long to answer");
  await expect(page.getByRole("button", { name: "Try Again" })).toBeVisible();
});

test("filters a page clears show their cleared choice", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:wsoList", () => ["Carolina", "Florida"]);
  await routeQuery(page, "reference:wsoRecords", (args) => {
    const record = (gender: string) => wireRow("reference:wsoRecords", { gender, wso: args.wso });
    return [record("Women"), record("Men")];
  });

  await page.goto("/wso-records");
  await page.getByLabel("Organization").selectOption("Carolina");
  await page.getByLabel("Gender").selectOption("Women");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByLabel("Organization").selectOption("Florida");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.getByLabel("Gender")).toHaveValue("");

  await page.getByLabel("Gender").selectOption("Women");
  await expect(page.locator("tbody tr")).toHaveCount(1);
});

test("adaptive records keep the gender choice usable through a failed load", async ({ page }) => {
  await mockSubscribedUser(page);
  let failWomen = true;
  await routeQuery(page, "reference:adaptiveRecords", (args) => {
    if (args.gender === "Women" && failWomen) {
      return errorAnswer("Server Error");
    }
    const classes = args.gender === "Women" ? ["69", "77"] : ["95", "110"];
    return classes.map((weight_class) => wireRow("reference:adaptiveRecords", { weight_class }));
  });

  await page.goto("/adaptive-records");
  await page.getByRole("combobox", { name: /^Weight Class/ }).selectOption("95kg");
  await expect(page.locator("tbody tr")).toHaveCount(1);

  await page.getByLabel("Gender").selectOption("Women");
  await expect(page.getByRole("alert")).toContainText("Could not load adaptive records");
  await expect(page.getByLabel("Gender")).toHaveValue("Women");

  failWomen = false;
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.getByRole("combobox", { name: /^Weight Class/ })).toHaveValue("");

  await page.getByLabel("Gender").selectOption("Men");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.getByLabel("Gender")).toHaveValue("Men");
});

test("results search shows the new athlete's answer, never the previous one's", async ({ page }) => {
  await mockSubscribedUser(page);
  const { held: firstHeld, release: releaseFirst } = heldAnswer();
  const sent: string[] = [];
  await routeQuery(page, "results:search", async (args) => {
    const query = String(args.query);
    if (!("startDate" in args)) return nameSuggestions([]);
    sent.push(query);
    if (query === "Ann Lee") await firstHeld;
    return resultsOf(query, [resultRow(query, `${query} Meet`)]);
  });

  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.fill("Ann Lee");
  await athleteSearch.press("Enter");
  await expect(page.getByLabel("Loading data")).toBeVisible();

  await athleteSearch.fill("Bo Kim");
  await athleteSearch.press("Enter");
  await expect(page.locator("tbody")).toContainText("Bo Kim Meet");
  expect(sent).toEqual(["Ann Lee", "Bo Kim"]);

  releaseFirst();
  await expectStays(page, async () => {
    await expect(page.locator("tbody")).toContainText("Bo Kim Meet");
    await expect(page.getByText("Ann Lee Meet")).toHaveCount(0);
  });
});

test("searching again for the same athlete searches again", async ({ page }) => {
  await mockSubscribedUser(page);
  let searches = 0;
  await routeQuery(page, "results:search", (args) => {
    if (!("startDate" in args)) return nameSuggestions([]);
    searches += 1;
    if (searches === 1) {
      return errorAnswer("Server Error");
    }
    return resultsOf("Ann Lee", [resultRow("Ann Lee", "Ann Lee Meet")]);
  });

  await page.goto("/results");
  const athleteSearch = page.getByLabel("Athlete", { exact: true });
  await athleteSearch.fill("Ann Lee");
  await athleteSearch.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Could not load results");

  await athleteSearch.press("Enter");
  await expect(page.locator("tbody")).toContainText("Ann Lee Meet");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(searches).toBe(2);
});

test("an unreadable answer is explained without naming the Convex function", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:standards", unreadableAnswer);

  await page.goto("/standards");
  await expect(page.getByRole("alert")).toContainText("Could not load standards: MeetCal sent an answer this page couldn't read");
  await expect(page.getByRole("alert")).not.toContainText("reference:standards");
});

test("a page shows a loading shell, then the app replaces it", async ({ page }) => {
  const { held: wasmHeld, release: releaseWasm } = heldAnswer();
  await page.route(/_bg\.wasm$/, async (route) => {
    await wasmHeld;
    await route.continue();
  });

  await page.goto("/privacy", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status").filter({ hasText: "Loading MeetCal…" })).toBeVisible();

  releaseWasm();
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
  await expect(page.locator("#app-loading")).toHaveCount(0);
});

for (const [name, pattern] of [
  ["Wasm binary", /_bg\.wasm$/],
  ["JavaScript loader", /\/meetcal-web-[0-9a-f]+\.js$/],
] as const) {
  test(`a ${name} that fails to load shows an error with a retry`, async ({ page }) => {
    await page.route(pattern, (route) => route.abort("internetdisconnected"));

    await page.goto("/standards");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("MeetCal couldn’t load. Check your connection and try again.");
    await expect(alert.getByRole("button", { name: "Try Again" })).toBeVisible();

    await page.unroute(pattern);
    await alert.getByRole("button", { name: "Try Again" }).click();
    await expect(page.locator("header.site-header")).toBeVisible();
    await expect(page.locator("#app-loading")).toHaveCount(0);
  });
}

test("a bootstrap that never loads still offers a reload", async ({ page }) => {
  await page.route("**/app-bootstrap-*.js", (route) => route.abort("internetdisconnected"));
  await page.goto("/standards");
  const reload = page.getByRole("link", { name: "Reload the page" });
  await expect(reload).toBeHidden();
  const reveal = await page.locator(".app-loading-slow").evaluate((element) => {
    const [animation] = element.getAnimations();
    const { playState, effect } = animation;
    animation.finish();
    return { playState, delayMs: effect?.getTiming().delay };
  });
  expect(reveal).toEqual({ playState: "running", delayMs: 10_000 });
  await expect(reload).toBeVisible();
  await expect(reload).toHaveCSS("color", await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--text)";
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }));

  await page.unroute("**/app-bootstrap-*.js");
  await reload.click();
  await expect(page).toHaveURL(/\/standards$/);
  await expect(page.locator("header.site-header")).toBeVisible();
  await expect(page.locator("#app-loading")).toHaveCount(0);
});

test("a bootstrap that reports its own error doesn't also offer the slow-load link", async ({ page }) => {
  await page.route(/_bg\.wasm$/, (route) => route.abort("internetdisconnected"));
  await page.goto("/standards");
  await expect(page.getByRole("alert").getByRole("button", { name: "Try Again" })).toBeVisible();
  await expect(page.locator(".app-loading-slow")).toBeHidden();
  await expect(page.locator(".app-loading-slow")).toHaveCSS("display", "none");
});

async function routeMeetData(page: Page) {
  await routeQuery(page, "meets:list", () => []);
  await routeQuery(page, "meets:schedule", () => [scheduleRow("Meet Alpha", { platform: "Alpha Platform" })]);
  await routeQuery(page, "meets:athletes", () => []);
  await routeQuery(page, "results:byMeet", () => []);
}

test("an addressed meet's sections wait for the meet list, then appear with its details", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeMeetData(page);
  let listAsked = false;
  const { held: listHeld, release: releaseList } = heldAnswer();
  await routeQuery(page, "meets:completed", async () => {
    listAsked = true;
    await listHeld;
    return [meetRow("Meet Alpha")];
  });

  await openApp(page, "/meet-center?meet=Meet%20Alpha");
  await expect.poll(() => listAsked).toBe(true);
  await expect(page.locator("#meet-search-input")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toHaveCount(0);
  await expect(page.locator(".meet-summary")).toHaveCount(0);

  releaseList();
  await expect(page.locator(".meet-summary")).toBeVisible();
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toBeVisible();
  await expect(page.locator("#meet-search-input")).toBeEnabled();
  await expect(page.locator("tbody").first()).toContainText("Alpha Platform");
});

test("an addressed meet's sections still show when the meet list fails, without its details", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeMeetData(page);
  await routeQuery(page, "meets:completed", () => errorAnswer("Server Error"));

  await openApp(page, "/meet-center?meet=Meet%20Alpha");
  await expect(page.getByRole("button", { name: "Try Again" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Schedule", exact: true })).toBeVisible();
  await expect(page.locator("tbody").first()).toContainText("Alpha Platform");
  await expect(page.locator(".meet-summary")).toHaveCount(0);
});

test("a short data page is at least a screen tall, so the footer starts below the first screen", async ({ page }) => {
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:standards", () => []);

  await page.goto("/standards");
  await expect(page.getByText("No standards match these filters.")).toBeVisible();
  const footer = page.locator("footer.site-footer");
  await expect(footer).toBeAttached();
  const { footerTop, viewportHeight } = await footer.evaluate((element) => ({
    footerTop: element.getBoundingClientRect().top,
    viewportHeight: window.innerHeight,
  }));
  expect(footerTop).toBeGreaterThanOrEqual(viewportHeight);
});
