import { expect, test, type Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility";
import { errorAnswer, mockAuth, routeAction, routeMutation, routeQuery } from "./support/api";
import { openApp } from "./support/app";
import { expectStays, heldAnswer } from "./support/timing";
import { type Fields, wireRow } from "./support/wire";

const MEET = "Turkey Cup";
const ENTRIES_URL = "https://usaweightlifting.sport80.com/public/events/15084/entries/21962";
const MEET_PAGE_URL = "https://usaweightlifting.sport80.com/public/events/15084";

type Edit = { kind: string; athlete?: string; fromSession?: number; fromPlatform?: string; occurrence?: number; toSession?: number; toPlatform?: string; session?: number; withSession?: number; date?: string; startTime?: string };
type Options = { days: { date: string; firstStart: string }[]; sessionMinutes: number; platforms: string[]; [key: string]: unknown };
type Call = { args: Record<string, unknown>; authorization: string | undefined };

const defaultOptions: Options = {
  days: [{ date: "2026-11-21", firstStart: "09:00" }],
  sessionMinutes: 120,
  breakMinutes: 0,
  maxAthletesPerPlatform: 15,
  maxSessionsPerDay: null,
  platforms: ["Red"],
  grouping: "weightClass",
  separateAgeGroups: true,
  order: "womenThenMen",
};

const previewPart = (at: string, overrides: Fields = {}) => wireRow("scheduleBuilder:preview", overrides, at, { base: "entries" });

const athlete = (key: string, name: string, weightClass: string, entryTotal: number) =>
  previewPart("sessions.groups.athletes", { key, memberId: key.split("|")[0], name, weightClass, entryTotal });

type Shape = { secondDay?: string; twins?: boolean };

function schedule(edits: Edit[], { secondDay, twins = false }: Shape = {}) {
  const first = [athlete("1|laney johnson", "Laney Johnson", "45", 60), athlete("2|ava smith", "Ava Smith", "53", 90)];
  const second = [athlete("3|mia lee", "Mia Lee", "77", 120)];
  if (twins) second.push(athlete("3|mia lee", "Mia Lee", "77", 125));
  for (const edit of edits) {
    if (edit.kind === "moveAthlete" && edit.toSession === 2) {
      const at = first.findIndex((a) => a.key === edit.athlete);
      if (at >= 0) second.push(...first.splice(at, 1));
    }
  }
  const retimed = edits.find((edit) => edit.kind === "setSessionTime");
  return {
    athletes: 3,
    sessions: [
      {
        id: 1,
        number: 1,
        date: "2026-11-21",
        startTime: retimed ? `${retimed.startTime}:00` : "09:00:00",
        weighInTime: "07:00:00",
        groups: [{ ...previewPart("sessions.groups"), ageGroup: "youth", label: "W 45, 53 (Youth)", weightClasses: ["45", "53"], athletes: first }],
      },
      {
        id: 2,
        number: 2,
        date: secondDay ?? "",
        startTime: secondDay ? "09:00:00" : "",
        weighInTime: secondDay ? "07:00:00" : "",
        groups: [{ ...previewPart("sessions.groups"), ageGroup: "masters", label: "W 77 (Masters)", weightClasses: ["77"], athletes: second }],
      },
    ],
    warnings: [{ code: "unscheduled", message: "1 session did not fit in the meet's days." }],
  };
}

const FLIGHT_TIMES = "W 77 · Weigh-In 9:00 AM · Start 11:00 AM\nW 87 · Weigh-In 10:00 AM · Start 12:00 PM";

type Match = { eventId: string; name: string; startDate: string; endDate: string; place: string; entriesUrl: string | null };
function publishedBoard(edits: Edit[], checkedAt: number, locked = false) {
  const board = schedule(edits.filter((edit) => edit.kind === "moveAthlete"));
  const placed = athlete("9|ella late", "Ella Late", "53", 110);
  const { rosterId: _unplaced, ...newcomer } = placed;
  const add = edits.find((edit) => edit.kind === "addAthlete" && edit.athlete === placed.key);
  const removed = edits.some((edit) => edit.kind === "removeAthlete" && edit.athlete === "2|ava smith");
  const sessions = board.sessions.map((session) => {
    const groups = session.groups.map((group) => {
      const kept = group.athletes.filter((a) => !(removed && a.key === "2|ava smith")).map((a) => (a.key === "2|ava smith" ? { ...a, withdrawn: true } : a));
      const ownTimes = session.id === 2 ? FLIGHT_TIMES : null;
      return { ...group, ownTimes, locked: locked && session.id === 2, athletes: add?.toSession === session.id ? [...kept, placed] : kept };
    });
    return { ...session, lockedPlatforms: locked && session.id === 2 ? ["Red"] : [], date: "2026-11-21", startTime: session.startTime || "11:00:00", weighInTime: session.weighInTime || "09:00:00", groups };
  });
  const withdrawn = removed ? [] : [{ athlete: { ...athlete("2|ava smith", "Ava Smith", "53", 90), seat: { session: 1, platform: "Red" }, withdrawn: true }, place: { session: 1, number: 1, platform: "Red" }, occurrence: 0 }];
  return {
    athletes: 3,
    sessions,
    warnings: [],
    changes: {
      checkedAt,
      added: add ? [] : [{ athlete: newcomer, suggestion: { session: 1, number: 1, platform: "Red" } }],
      withdrawn,
      addedNote: add ? "Every new athlete is placed." : "1 new athlete isn’t placed, so they stay off the start list when you publish.",
      withdrawnNote: removed ? "1 athlete comes off the start list when you publish." : "1 athlete is marked on the board. Remove takes them off the start list when you publish.",
    },
  };
}

type SavedBasis = { base: string; baseVersion: string | null };
const ON_ENTRIES: SavedBasis = { base: "entries", baseVersion: null };
const savedDraft = (edits: Edit[], updatedAt: number, options = defaultOptions, basis = ON_ENTRIES) => ({ meet: MEET, options, edits, basis, updatedAt });

type MockSetup = Shape & { published?: boolean; organizer?: boolean; locked?: boolean; signedIn?: boolean; loadError?: string; refuseSessionMinutes?: number[]; platforms?: string[]; matches?: Match[]; truncated?: boolean };

async function mockBuilder(page: Page, { published = false, organizer = false, locked = false, signedIn = false, loadError = "", refuseSessionMinutes = [], platforms = defaultOptions.platforms, matches = [], truncated = false, ...shape }: MockSetup = {}) {
  const meetDays = shape.secondDay ? ["2026-11-21", shape.secondDay] : ["2026-11-21"];
  const options = { ...defaultOptions, platforms, days: meetDays.map((date) => ({ date, firstStart: "09:00" })) };
  const { setUser } = await mockAuth(page, { signedIn });
  const calls = {
    signIn: () => setUser("user_ci"),
    loads: [] as Call[],
    searches: [] as Call[],
    previews: [] as Call[],
    exports: [] as Call[],
    saves: [] as Call[],
    publishes: [] as Call[],
    publications: [] as Call[],
    deletes: [] as Call[],
    draft: null as ReturnType<typeof savedDraft> | null,
    sport80: { checkedAt: Date.UTC(2026, 10, 12, 15) },
    liveVersion: published ? "pub_1" : null,
    clearedVersion: null as string | null,
    source: null as { options: Options; edits: Edit[]; basis: SavedBasis } | null,
  };
  const record = (list: Call[], route: { request(): { headers(): Record<string, string> } }, args: Record<string, unknown>) =>
    list.push({ args, authorization: route.request().headers().authorization });
  await routeAction(page, "scheduleBuilderLoad:load", (args, route) => {
    record(calls.loads, route, args);
    if (loadError) return errorAnswer("Server Error", { status: 422, error: loadError });
    return wireRow("scheduleBuilderLoad:load", { meet: MEET, refreshed: true });
  });
  await routeAction(page, "scheduleBuilderLoad:search", (args, route) => {
    record(calls.searches, route, args);
    return { results: matches, truncated };
  });
  await routeQuery(page, "scheduleBuilder:defaults", () =>
    wireRow("scheduleBuilder:defaults", {
      meet: MEET,
      startDate: "2026-11-21",
      endDate: meetDays.at(-1),
      timeZone: "America/Chicago",
      options,
      sport80Link: MEET_PAGE_URL,
      version: calls.liveVersion ?? calls.clearedVersion,
      published: calls.liveVersion ? { version: calls.liveVersion, options, source: calls.source } : null,
    }),
  );
  await routeQuery(page, "scheduleBuilder:preview", (args, route) => {
    record(calls.previews, route, args);
    if (refuseSessionMinutes.includes((args.options as Options).sessionMinutes)) {
      return errorAnswer("Server Error", { status: 400, error: "the first session on 2026-11-21 would end after midnight" });
    }
    const board = args.base === "published" ? publishedBoard(args.edits as Edit[], calls.sport80.checkedAt, locked) : schedule(args.edits as Edit[], shape);
    return { ...board, previewHash: `preview_${calls.previews.length}` };
  });
  await routeQuery(page, "scheduleBuilder:exportFile", (args, route) => {
    record(calls.exports, route, args);
    if (args.format === "csv") {
      return { fileName: "turkey-cup-schedule.csv", contentType: "text/csv; charset=utf-8", encoding: "utf8", content: "Session,Platform\r\n1,Red" };
    }
    return {
        fileName: "turkey-cup-schedule.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        encoding: "base64",
        content: Buffer.from("PK\u0003\u0004workbook").toString("base64"),
      };
  });
  await routeQuery(page, "scheduleBuilder:draft", () => ({ saved: calls.draft, revision: calls.draft?.updatedAt ?? null }));
  await routeQuery(page, "scheduleBuilder:drafts", () =>
    calls.deletes.length > 0 ? [] : [{ meet: MEET, updatedAt: calls.draft?.updatedAt ?? Date.UTC(2026, 10, 10) }],
  );
  await routeMutation(page, "scheduleBuilder:saveDraft", (args, route) => {
    record(calls.saves, route, args);
    calls.draft = savedDraft(args.edits as Edit[], Date.now(), args.options as Options, { base: args.base as string, baseVersion: args.baseVersion as string | null });
    return { meet: MEET, updatedAt: calls.draft.updatedAt };
  });
  await routeMutation(page, "scheduleBuilder:deleteDraft", (args, route) => {
    record(calls.deletes, route, args);
    return { deleted: true };
  });
  await routeMutation(page, "schedulePublications:publish", (args, route) => {
    record(calls.publishes, route, args);
    if (!organizer) return { status: "pending", sessions: 2, athletes: 3, version: "pub_1" };
    calls.liveVersion = `pub_${calls.publishes.length + 1}`;
    return { status: "live", sessions: 2, athletes: 3, version: calls.liveVersion };
  });
  await routeQuery(page, "schedulePublications:publications", (args, route) => {
    record(calls.publications, route, args);
    const publications = calls.publishes.map((_, i) => ({ id: `pub_${i}`, status: organizer ? "approved" : "pending", createdAt: Date.UTC(2026, 10, 12), decidedAt: null }));
    return { organizer, publications };
  });
  return calls;
}

async function loadAndBuild(page: Page, link = ENTRIES_URL) {
  await openApp(page, "/schedule-builder");
  await page.getByLabel("Sport80 Link or Meet Name").fill(link);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page).toHaveURL(/\/schedule-builder\?meet=Turkey(%20|\+)Cup$/);
  await expect(page.getByRole("heading", { level: 2, name: MEET })).toBeVisible();
  await page.getByRole("button", { name: "Build Schedule" }).click();
  await expect(page.getByTestId("schedule-board")).toBeVisible();
}

const sessionCard = (page: Page, number: number) =>
  page.locator("article.builder-session").filter({ has: page.getByRole("heading", { level: 3, name: `Session ${number}`, exact: true }) });

const moved = (athleteKey: string): Edit => ({ kind: "moveAthlete", athlete: athleteKey, fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" });

async function moveToSession2(page: Page, name: string) {
  await page.getByRole("button", { name: `${name}: Move To…` }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText(name);
}

async function holdPreviews(page: Page) {
  const { held, release } = heldAnswer();
  await routeQuery(page, "scheduleBuilder:preview", async (_args, route) => {
    await held;
    await route.fallback();
  });
  return release;
}

async function deleteWithoutBeingAsked(page: Page) {
  await page.getByRole("link", { name: "Load Another Meet" }).click();
  await page.getByRole("button", { name: `Delete the saved schedule for ${MEET}` }).click();
  await expect(page.getByText("No saved schedules yet.")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
}

const keptWork = (page: Page) => page.evaluate((meet) => localStorage.getItem(`meetcal.scheduleBuilder:${meet}`), MEET);

test("signed out, a meet loads, builds, takes an edit, exports and prints", async ({ page }) => {
  const calls = await mockBuilder(page);
  await page.addInitScript(() => {
    Object.assign(window, { __printed: 0 });
    window.print = () => {
      (window as unknown as { __printed: number }).__printed += 1;
    };
  });
  await loadAndBuild(page);

  expect(calls.loads.map((call) => call.args)).toEqual([{ url: ENTRIES_URL }]);
  expect(calls.previews.at(-1)?.args).toEqual({ meet: MEET, options: defaultOptions, edits: [], base: "entries" });
  expect(calls.previews.every((call) => call.authorization === undefined)).toBe(true);
  await expect(page.getByRole("list", { name: "Warnings" })).toContainText("1 session did not fit");
  await expect(sessionCard(page, 1)).toContainText("November 21, 2026 · Weigh-In 7:00 AM · Start 9:00 AM");
  await expect(sessionCard(page, 1)).toContainText("W 45, 53 (Youth)");
  await expect(sessionCard(page, 2)).toContainText("No Time");

  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await expect(page.getByRole("button", { name: "Laney Johnson: Move To…" })).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  expect(calls.previews.at(-1)?.args.edits).toEqual([{ kind: "moveAthlete", athlete: "1|laney johnson", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }]);

  const exportButton = page.getByRole("button", { name: "Export", exact: true });
  const exports = page.getByRole("group", { name: "Export" });
  const exportStatus = page.locator(".builder-toolbar").getByRole("status");
  await expect(exportStatus).toBeAttached();
  await expect(exportStatus).toHaveText("");
  await expect(exportButton).toHaveAttribute("aria-expanded", "false");
  await exportButton.click();
  await expect(exportButton).toHaveAttribute("aria-expanded", "true");
  await expect(exports.getByRole("button")).toHaveText(["CSV", "Excel", "PDF"]);
  const csv = page.waitForEvent("download");
  await exports.getByRole("button", { name: "CSV" }).click();
  expect((await csv).suggestedFilename()).toBe("turkey-cup-schedule.csv");
  await expect(exports).toHaveCount(0);
  await expect(exportButton).toBeFocused();
  const xlsx = page.waitForEvent("download");
  await exportButton.click();
  await exports.getByRole("button", { name: "Excel" }).click();
  const workbook = await xlsx;
  expect(workbook.suggestedFilename()).toBe("turkey-cup-schedule.xlsx");
  const bytes = await (await workbook.createReadStream()).toArray();
  expect(Buffer.concat(bytes).toString("latin1")).toBe("PK\u0003\u0004workbook");
  expect(calls.exports.map((call) => call.args.format)).toEqual(["csv", "xlsx"]);
  expect(calls.exports.at(-1)?.args.edits).toEqual(calls.previews.at(-1)?.args.edits);

  await exportButton.click();
  await exports.getByRole("button", { name: "PDF" }).click();
  expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
  await expect(exports).toHaveCount(0);
  expect(calls.exports).toHaveLength(2);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("header.site-header")).toBeHidden();
  await expect(page.locator(".builder-options")).toBeHidden();
  await expect(page.getByRole("button", { name: "Laney Johnson: Move To…" })).toBeHidden();
  await expect(exportButton).toBeHidden();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await page.emulateMedia({ media: "screen" });

  await expect(page.getByRole("button", { name: "Sign In to Publish" })).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
  expect(calls.previews.at(-1)?.args.edits).toEqual([]);

  await page.getByRole("button", { name: "Ava Smith: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await page.reload();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  expect(calls.previews.at(-1)?.args.edits).toEqual([{ kind: "moveAthlete", athlete: "2|ava smith", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }]);
});

test("a session can be retimed and swapped, and building again asks before dropping edits", async ({ page }) => {
  const calls = await mockBuilder(page);
  await loadAndBuild(page);

  await page.getByRole("button", { name: "Session 1: Edit Time" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Time" });
  await dialog.getByLabel("Start Time").fill("10:30");
  await dialog.getByRole("button", { name: "Save Time" }).click();
  await expect(sessionCard(page, 1)).toContainText("Start 10:30 AM");

  await page.getByRole("button", { name: "Session 1: Swap With…" }).click();
  await page.getByRole("group", { name: "Swap With…" }).getByRole("button", { name: /^Session 2 · No Time$/ }).click();
  await expect.poll(() => calls.previews.at(-1)?.args.edits).toEqual([
    { kind: "setSessionTime", session: 1, date: "2026-11-21", startTime: "10:30" },
    { kind: "swapSessions", session: 1, withSession: 2 },
  ]);

  await expect(page.getByRole("button", { name: "Move Class: 45", exact: true })).toHaveText("Move Class: 45");
  await page.getByRole("button", { name: "Move Class: 45", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Move Class To…" })).toHaveCount(0);

  await page.getByLabel("Session Length (Minutes)").fill("90");
  await page.getByRole("button", { name: "Build Again" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Building again discards your 2 edits.");
  await expect(page.getByRole("button", { name: "Keep Editing" })).toBeFocused();
  await page.getByRole("button", { name: "Keep Editing" }).click();
  await expect(page.getByRole("button", { name: "Build Again" })).toBeFocused();
  expect(calls.previews.at(-1)?.args.edits).toHaveLength(2);
  await page.getByRole("button", { name: "Build Again" }).click();
  await page.getByRole("button", { name: "Discard Edits and Build" }).click();
  await expect.poll(() => calls.previews.at(-1)?.args).toEqual({ meet: MEET, options: { ...defaultOptions, sessionMinutes: 90 }, edits: [], base: "entries" });

  await page.getByLabel("Session Length (Minutes)").fill("5");
  await page.getByRole("button", { name: "Build Again" }).click();
  await expect(page.getByRole("alert")).toContainText("Session length must be a whole number from 15 to 480.");

  await page.getByLabel("Session Length (Minutes)").fill("120");
  await page.getByLabel("First start on November 21, 2026").fill("01:59");
  await page.getByRole("button", { name: "Build Again" }).click();
  await expect(page.getByRole("alert")).toHaveText("The first start on November 21, 2026 leaves no time for its weigh-in 2 hours before.");
  await page.getByLabel("First start on November 21, 2026").fill("23:00");
  await page.getByRole("button", { name: "Build Again" }).click();
  await expect(page.getByRole("alert")).toHaveText("The first session on November 21, 2026 would end after midnight.");
  expect(calls.previews.at(-1)?.args.options).toEqual({ ...defaultOptions, sessionMinutes: 90 });
});

test("the board's menus open, choose and close from the keyboard, and focus follows", async ({ page }) => {
  const calls = await mockBuilder(page);
  await loadAndBuild(page);

  const trigger = page.getByRole("button", { name: "Laney Johnson: Move To…" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const list = page.getByRole("group", { name: "Move To…" });
  await page.keyboard.press("Tab");
  await expect(list.getByRole("button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(list.getByRole("button", { name: "Session 2 · Red" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  expect(calls.previews.at(-1)?.args.edits).toEqual([{ kind: "moveAthlete", athlete: "1|laney johnson", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }]);
  await expect(page.getByRole("button", { name: "Ava Smith: Move To…" })).toBeFocused();

  await page.getByRole("button", { name: "Session 1: Edit Time" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Time" });
  await expect(dialog.getByLabel("Date")).toBeFocused();
  await dialog.getByLabel("Start Time").fill("11:00");
  await dialog.getByLabel("Start Time").press("Enter");
  await expect(sessionCard(page, 1)).toContainText("Start 11:00 AM");
  await expect(page.getByRole("button", { name: "Session 1: Edit Time" })).toBeFocused();

  const exportButton = page.getByRole("button", { name: "Export", exact: true });
  await exportButton.focus();
  await page.keyboard.press("Enter");
  await expect(exportButton).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("group", { name: "Export" }).getByRole("button", { name: "CSV" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Export" })).toHaveCount(0);
  await expect(exportButton).toBeFocused();
  await expect(exportButton).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const xlsx = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  expect((await xlsx).suggestedFilename()).toBe("turkey-cup-schedule.xlsx");
  await expect(exportButton).toBeFocused();
  expect(calls.exports.map((call) => call.args.format)).toEqual(["xlsx"]);
});

test("the board is inert while the next answer loads", async ({ page }) => {
  await mockBuilder(page);
  await loadAndBuild(page);
  const release = await holdPreviews(page);
  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(page.getByTestId("schedule-board")).toHaveAttribute("inert", "");
  release();
  await expect(page.getByTestId("schedule-board")).not.toHaveAttribute("inert");
});

test("a day-2 session's Edit Time opens on day 2", async ({ page }) => {
  const calls = await mockBuilder(page, { secondDay: "2026-11-22" });
  await loadAndBuild(page);
  await expect(sessionCard(page, 2)).toContainText("November 22, 2026");

  await page.getByRole("button", { name: "Session 2: Edit Time" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Time" });
  await expect(dialog.getByLabel("Date")).toHaveValue("2026-11-22");
  await expect(dialog.getByLabel("Date").locator("option:checked")).toHaveText("November 22, 2026");
  await dialog.getByLabel("Start Time").fill("13:00");
  await dialog.getByRole("button", { name: "Save Time" }).click();
  await expect.poll(() => calls.previews.at(-1)?.args.edits).toEqual([{ kind: "setSessionTime", session: 2, date: "2026-11-22", startTime: "13:00" }]);
});

test("entrants who share an identity open their own Move To lists", async ({ page }) => {
  await mockBuilder(page, { twins: true });
  await loadAndBuild(page);
  const twins = page.getByRole("button", { name: "Mia Lee: Move To…" });
  await expect(twins).toHaveCount(2);
  await twins.first().click();
  await expect(twins.first()).toHaveAttribute("aria-expanded", "true");
  await expect(twins.last()).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("group", { name: "Move To…" })).toHaveCount(1);
});

test("a build the server refuses keeps the edits", async ({ page }) => {
  const calls = await mockBuilder(page, { refuseSessionMinutes: [100] });
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");

  await page.getByLabel("Session Length (Minutes)").fill("100");
  await page.getByRole("button", { name: "Build Again" }).click();
  await page.getByRole("button", { name: "Discard Edits and Build" }).click();
  await expect(page.locator(".builder-options").getByRole("alert")).toContainText("This schedule couldn’t be built, so your edits are kept");
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  expect(calls.previews.some((call) => (call.args.options as Options).sessionMinutes === 100)).toBe(true);
  expect(calls.previews.at(-1)?.args).toEqual({
    meet: MEET,
    options: defaultOptions,
    edits: [{ kind: "moveAthlete", athlete: "1|laney johnson", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }],
    base: "entries",
  });
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
});

test("the meet's Sport80 page loads too", async ({ page }) => {
  const calls = await mockBuilder(page);
  await openApp(page, "/schedule-builder");
  await expect(page.getByLabel("Sport80 Link or Meet Name")).toHaveAttribute("placeholder", `Turkey Cup or ${MEET_PAGE_URL.replace("15084", "12345")}`);
  await loadAndBuild(page, MEET_PAGE_URL);
  expect(calls.loads.map((call) => call.args)).toEqual([{ url: MEET_PAGE_URL }]);
  await expect(sessionCard(page, 1)).toContainText("Weigh-In 7:00 AM · Start 9:00 AM");
});

test("a load Sport80 refuses shows the server's reason", async ({ page }) => {
  await mockBuilder(page, { loadError: "Sport80 hasn't set this meet's dates yet" });
  await openApp(page, "/schedule-builder");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Type the meet’s name or paste its Sport80 link.");
  await page.getByLabel("Sport80 Link or Meet Name").fill(ENTRIES_URL);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Sport80 hasn't set this meet's dates yet");
  await expect(page).toHaveURL(/\/schedule-builder$/);
});

const TURKEY_CUP: Match = { eventId: "15084", name: MEET, startDate: "2026-11-21", endDate: "2026-11-21", place: "Saint Joseph, Missouri", entriesUrl: ENTRIES_URL };
const UNLISTED: Match = { eventId: "15090", name: "Turkey Open", startDate: "2026-12-05", endDate: "2026-12-06", place: "Austin, Texas", entriesUrl: null };

test("a meet's name searches Sport80 on Enter, and a match loads from its entries list", async ({ page }) => {
  const calls = await mockBuilder(page, { matches: [TURKEY_CUP, UNLISTED] });
  await openApp(page, "/schedule-builder");
  const field = page.getByLabel("Sport80 Link or Meet Name");
  await field.pressSequentially("Turkey Cup");
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  expect(calls.searches).toHaveLength(0);
  await field.press("Enter");
  const matches = page.getByRole("list", { name: "Matching Meets" });
  await expect(matches.getByRole("listitem")).toHaveCount(2);
  expect(calls.searches.map((call) => call.args)).toEqual([{ query: "Turkey Cup" }]);
  await expect(matches.getByRole("listitem").first()).toContainText("November 21, 2026 · Saint Joseph, Missouri");
  await expect(matches.getByRole("listitem").last()).toContainText("December 5, 2026 – December 6, 2026 · Austin, Texas");
  const unlisted = matches.getByRole("listitem").filter({ hasText: "Turkey Open" });
  await expect(unlisted).toContainText("No Entry List Yet");
  await expect(unlisted.getByRole("button")).toHaveCount(0);
  await expect(page.getByText("Sport80 has more matches")).toHaveCount(0);

  await matches.getByRole("button", { name: "Load Turkey Cup, November 21, 2026 · Saint Joseph, Missouri" }).click();
  await expect(page).toHaveURL(/\/schedule-builder\?meet=Turkey(%20|\+)Cup$/);
  expect(calls.loads.map((call) => call.args)).toEqual([{ url: ENTRIES_URL }]);
  expect(calls.searches).toHaveLength(1);
});

test("a search with no matches says so, and a long one says there are more", async ({ page }) => {
  await mockBuilder(page);
  await openApp(page, "/schedule-builder");
  await page.getByLabel("Sport80 Link or Meet Name").fill("Nowhere Open");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No upcoming Sport80 meets match “Nowhere Open”.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Matching Meets" })).toHaveCount(0);

  await routeAction(page, "scheduleBuilderLoad:search", () => ({ results: [TURKEY_CUP], truncated: true }));
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("list", { name: "Matching Meets" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("Sport80 has more matches than these. Add more of the name to narrow them.")).toBeVisible();
});

test("only the latest search's answer is shown", async ({ page }) => {
  const calls = await mockBuilder(page, { matches: [TURKEY_CUP] });
  const { held, release } = heldAnswer();
  await routeAction(page, "scheduleBuilderLoad:search", async (args, route) => {
    if (args.query !== "Turkey") return route.fallback();
    await held;
    return { results: [UNLISTED], truncated: false };
  });
  await openApp(page, "/schedule-builder");
  const field = page.getByLabel("Sport80 Link or Meet Name");
  await field.fill("Turkey");
  await field.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Searching Sport80’s upcoming meets…" })).toBeVisible();
  await expect(page.locator(".builder-load-form")).toHaveAttribute("aria-busy", "true");
  await field.fill("Turkey Cup");
  await field.press("Enter");
  const matches = page.getByRole("list", { name: "Matching Meets" });
  await expect(matches).toContainText(MEET);
  release();
  await expectStays(page, async () => {
    expect(calls.searches.map((call) => call.args.query)).toEqual(["Turkey Cup"]);
    await expect(matches.getByRole("listitem")).toHaveCount(1);
    await expect(matches).not.toContainText("Turkey Open");
  });
});

test("Build Again's options are kept on reload once its schedule is built", async ({ page }) => {
  const calls = await mockBuilder(page);
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await page.getByLabel("Session Length (Minutes)").fill("90");
  await page.getByRole("button", { name: "Build Again" }).click();
  await page.getByRole("button", { name: "Discard Edits and Build" }).click();
  await expect.poll(() => calls.previews.at(-1)?.args).toEqual({ meet: MEET, options: { ...defaultOptions, sessionMinutes: 90 }, edits: [], base: "entries" });
  await expect(page.getByTestId("schedule-board")).not.toHaveAttribute("inert");
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");

  await page.reload();
  await expect(page.getByTestId("schedule-board")).toBeVisible();
  await expect(page.getByLabel("Session Length (Minutes)")).toHaveValue("90");
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  expect(calls.previews.at(-1)?.args).toEqual({ meet: MEET, options: { ...defaultOptions, sessionMinutes: 90 }, edits: [], base: "entries" });
});

test("Move To names which of two entrants sharing an identity it moves", async ({ page }) => {
  const calls = await mockBuilder(page, { twins: true });
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Mia Lee: Move To…" }).last().click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 1 · Red" }).click();
  await expect.poll(() => calls.previews.at(-1)?.args.edits).toEqual([
    { kind: "moveAthlete", athlete: "3|mia lee", fromSession: 2, fromPlatform: "Red", occurrence: 1, toSession: 1, toPlatform: "Red" },
  ]);
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Mia Lee: Move To…" }).first().click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 1 · Red" }).click();
  await expect.poll(() => calls.previews.at(-1)?.args.edits).toEqual([
    { kind: "moveAthlete", athlete: "3|mia lee", fromSession: 2, fromPlatform: "Red", occurrence: 0, toSession: 1, toPlatform: "Red" },
  ]);
});

test("a second build while a rebuild loads still keeps the first edits when it is refused", async ({ page }) => {
  const calls = await mockBuilder(page, { refuseSessionMinutes: [100, 110] });
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");

  const { held, release } = heldAnswer();
  await routeQuery(page, "scheduleBuilder:preview", async (args, route) => {
    if ((args.options as Options).sessionMinutes !== 100) return route.fallback();
    await held;
    await route.fallback();
  });
  await page.getByLabel("Session Length (Minutes)").fill("100");
  await page.getByRole("button", { name: "Build Again" }).click();
  await page.getByRole("button", { name: "Discard Edits and Build" }).click();
  await expect(page.getByTestId("schedule-board")).toHaveAttribute("inert", "");
  await page.getByLabel("Session Length (Minutes)").fill("110");
  await page.getByRole("button", { name: "Build Again" }).click();
  await expect(page.locator(".builder-options").getByRole("alert")).toContainText("This schedule couldn’t be built, so your edits are kept");
  const kept = {
    meet: MEET,
    options: defaultOptions,
    edits: [{ kind: "moveAthlete", athlete: "1|laney johnson", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }],
    base: "entries",
  };
  await expect.poll(() => calls.previews.at(-1)?.args).toEqual(kept);
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  release();
  await expectStays(page, async () => {
    await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
    await expect(page.getByLabel("Session Length (Minutes)")).toHaveValue("110");
  });
});

test("a refused build without edits doesn't claim to keep any", async ({ page }) => {
  await mockBuilder(page, { refuseSessionMinutes: [100] });
  await loadAndBuild(page);
  await page.getByLabel("Session Length (Minutes)").fill("100");
  await page.getByRole("button", { name: "Build Again" }).click();
  const alert = page.locator(".builder-options").getByRole("alert");
  await expect(alert).toHaveText("This schedule couldn’t be built: The first session on 2026-11-21 would end after midnight");
});

test("the board takes no edits while a publish is on its way", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Ava Smith: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  const { held, release } = heldAnswer();
  await routeMutation(page, "schedulePublications:publish", async (_args, route) => {
    await held;
    await route.fallback();
  });
  const publish = page.getByRole("region", { name: "Publish to MeetCal" });
  await publish.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(publish.getByRole("button", { name: "Publishing…" })).toBeDisabled();
  await expect(page.getByTestId("schedule-board")).toHaveAttribute("inert", "");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  release();
  await expect(publish.getByRole("heading", { name: "Sent for Review" })).toBeVisible();
  await expect(page.getByTestId("schedule-board")).not.toHaveAttribute("inert", "");
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(calls.publishes.at(-1)?.args.edits).toEqual([{ kind: "moveAthlete", athlete: "2|ava smith", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }]);
});

test("a platform published in several rows at their own times shows one line per row", async ({ page }) => {
  await mockBuilder(page, { signedIn: true, published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const times = sessionCard(page, 2).locator(".builder-group-time");
  await expect(times).toBeVisible();
  expect(await times.evaluate((element) => (element as HTMLElement).innerText)).toBe(FLIGHT_TIMES);
  await expect(sessionCard(page, 1).locator(".builder-group-time")).toBeHidden();
});

test("a platform with several published rows offers no edit that would touch it", async ({ page }) => {
  await mockBuilder(page, { signedIn: true, published: true, locked: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const second = sessionCard(page, 2);
  await expect(second).toContainText("Mia Lee");
  await expect(second.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Session 2: Swap With…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Session 2: Edit Time" })).toHaveCount(0);
  await page.getByRole("button", { name: "Session 1: Swap With…" }).click();
  await expect(page.getByRole("group", { name: "Swap With…" }).getByRole("button", { name: /^Session 2 · / })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await expect(page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const changes = page.getByRole("region", { name: "Sport80 Changes" });
  await changes.getByRole("button", { name: "Ella Late: Add To…" }).click();
  await expect(page.getByRole("group", { name: "Add To…" }).getByRole("button", { name: "Session 1 · Red" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Add To…" }).getByRole("button", { name: "Session 2 · Red" })).toHaveCount(0);
});

test("a publish on its way holds Rebuild From Scratch and the Sport80 changes too", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const changes = page.getByRole("region", { name: "Sport80 Changes" });
  await expect(changes).toContainText("1 new athlete isn’t placed");
  const rebuild = page.locator(".builder-options").getByRole("button", { name: "Rebuild From Scratch" });
  await rebuild.click();
  const confirm = page.getByRole("alertdialog", { name: "Rebuild From Scratch?" });
  const confirmRebuild = confirm.getByRole("button", { name: "Rebuild From Scratch" });
  await expect(confirmRebuild).toBeEnabled();
  const { held, release } = heldAnswer();
  await routeMutation(page, "schedulePublications:publish", async (_args, route) => {
    await held;
    await route.fallback();
  });
  const publish = page.getByRole("region", { name: "Publish to MeetCal" });
  await publish.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(publish.getByRole("button", { name: "Publishing…" })).toBeDisabled();
  await expect(rebuild).toBeDisabled();
  await expect(confirmRebuild).toBeDisabled();
  await expect(changes.locator(".builder-change-lists")).toHaveAttribute("inert", "");
  await expect(changes.getByRole("button", { name: "Check Sport80 Now" })).toBeDisabled();
  release();
  await expect(publish.getByRole("heading", { name: "Sent for Review" })).toBeVisible();
  await expect(changes.locator(".builder-change-lists")).not.toHaveAttribute("inert", "");
  await expect(rebuild).toBeEnabled();
  expect(calls.publishes.at(-1)?.args).toMatchObject({ base: "published", edits: [] });
  expect(calls.previews.every((call) => call.args.base === "published")).toBe(true);
});

test("signed in, drafts save and list, and a publish is sent for review", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  await openApp(page, "/schedule-builder");
  const drafts = page.getByRole("region", { name: "Saved Schedules" });
  await expect(drafts.getByRole("link", { name: MEET })).toHaveAttribute("href", "/schedule-builder?meet=Turkey%20Cup");

  await loadAndBuild(page);
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(calls.saves).toEqual([{ args: { meet: MEET, options: defaultOptions, edits: [], base: "entries", baseVersion: null, expectedDraft: null }, authorization: "Bearer token_user_ci" }]);

  const publish = page.getByRole("region", { name: "Publish to MeetCal" });
  await expect(publish.getByLabel("Contact Email")).toHaveValue("user_ci@example.com");
  await expect(publish).toContainText("A meet’s first publish is reviewed before it goes live");
  await publish.getByRole("button", { name: "Publish" }).click();
  await expect(publish.getByRole("heading", { name: "Sent for Review" })).toBeVisible();
  await expect(publish.getByRole("status")).toContainText("2 sessions and 3 athletes");
  expect(calls.publishes).toEqual([
    { args: { meet: MEET, options: defaultOptions, edits: [], base: "entries", baseVersion: null, expectedDraft: calls.draft?.updatedAt, previewHash: "preview_1", expectedPublication: null, contactEmail: "user_ci@example.com" }, authorization: "Bearer token_user_ci" },
  ]);
  await expect(publish.getByText("In Review")).toBeVisible();
  expect(calls.publications.every((call) => call.authorization === "Bearer token_user_ci")).toBe(true);
  await expect(publish.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Ava Smith: Move To…" }).click();
  await page.getByRole("group", { name: "Move To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await expect(publish.getByRole("heading", { name: "Sent for Review" })).toHaveCount(0);
  await publish.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(publish.getByRole("heading", { name: "Sent for Review" })).toBeVisible();
  expect(calls.publishes.map((call) => call.args.edits)).toEqual([[], [{ kind: "moveAthlete", athlete: "2|ava smith", fromSession: 1, fromPlatform: "Red", occurrence: 0, toSession: 2, toPlatform: "Red" }]]);
  await expect(publish.getByText("In Review")).toHaveCount(2);

  await page.getByRole("link", { name: "Load Another Meet" }).click();
  const deleteButton = drafts.getByRole("button", { name: `Delete the saved schedule for ${MEET}` });
  await deleteButton.click();
  const confirm = page.getByRole("alertdialog", { name: "Delete Your Unsaved Edits Too?" });
  await expect(confirm).toContainText("This browser has edits to Turkey Cup that aren’t in the saved schedule.");
  await confirm.getByRole("button", { name: "Keep Schedule" }).click();
  await expect(deleteButton).toBeFocused();
  expect(calls.deletes).toEqual([]);
  expect(await keptWork(page)).not.toBeNull();
  await deleteButton.click();
  await confirm.getByRole("button", { name: "Delete Schedule and Edits" }).click();
  await expect(drafts).toContainText("No saved schedules yet.");
  expect(calls.deletes.map((call) => call.args)).toEqual([{ meet: MEET, expectedDraft: calls.draft?.updatedAt }]);
  expect(await keptWork(page)).toBeNull();
});

test("a late save cannot replace another tab's recovery copy", async ({ page, context }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  const other = await context.newPage();
  const second = await mockBuilder(other, { signedIn: true });
  const { held, release } = heldAnswer();
  await routeMutation(page, "scheduleBuilder:saveDraft", async (_, route) => {
    await held;
    await route.fallback();
  });
  await loadAndBuild(page);
  await openApp(other, "/schedule-builder?meet=Turkey%20Cup");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await moveToSession2(other, "Ava Smith");
  const recovery = await keptWork(other);
  release();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(await keptWork(other)).toBe(recovery);
  second.draft = calls.draft;
  await other.reload();
  await other.getByRole("button", { name: "Keep This Schedule" }).click();
  await expect(sessionCard(other, 2)).toContainText("Ava Smith");
});

test("a delayed save leaves later edits unsaved and a conflicting retry asks before replacing either copy", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  const { held, release } = heldAnswer();
  const attempts: unknown[] = [];
  await routeMutation(page, "scheduleBuilder:saveDraft", async (args, route) => {
    attempts.push(args.expectedDraft);
    if (attempts.length === 1) {
      await held;
      return { meet: MEET, updatedAt: 100 };
    }
    if (attempts.length === 2) return errorAnswer("Server Error", { status: 409, code: "draft_changed", error: "Draft changed" });
    await route.fallback();
  });
  await loadAndBuild(page);
  const save = page.getByRole("button", { name: "Save Draft" });
  const publish = page.getByRole("button", { name: "Publish", exact: true });
  await save.click();
  await expect(publish).toBeDisabled();
  await moveToSession2(page, "Ava Smith");
  calls.draft = savedDraft([moved("1|laney johnson")], 200);
  release();
  await expect(save).toBeEnabled();
  await save.click();
  const choice = page.getByRole("alertdialog", { name: "Which Schedule Do You Want to Keep?" });
  await expect(choice).toBeVisible();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await choice.getByRole("button", { name: "Keep This Schedule" }).click();
  await save.click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(attempts).toEqual([null, 100, 200]);
  expect(calls.draft?.edits).toEqual([moved("2|ava smith")]);
});

test("a deleted draft stays deleted until the editor chooses to save again", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  calls.draft = savedDraft([], 100);
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Laney Johnson");
  await routeQuery(page, "scheduleBuilder:draft", () => ({ saved: null, revision: 101 }));
  await routeMutation(page, "scheduleBuilder:saveDraft", (args, route) => args.expectedDraft === 100 ? errorAnswer("Server Error", { status: 409, code: "draft_changed", error: "Deleted" }) : route.fallback());
  const save = page.getByRole("button", { name: "Save Draft" });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("The saved draft was deleted");
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  expect(calls.saves).toEqual([]);
  await save.click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(calls.saves[0]?.args.expectedDraft).toBe(101);
});

test("a save refused because another browser saved and deleted a draft says so", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  await loadAndBuild(page);
  await routeQuery(page, "scheduleBuilder:draft", () => ({ saved: null, revision: 101 }));
  await routeMutation(page, "scheduleBuilder:saveDraft", (args, route) => (args.expectedDraft === null ? errorAnswer("Server Error", { status: 409, code: "draft_changed", error: "Deleted" }) : route.fallback()));
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("alert")).toContainText("The saved draft was deleted");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(calls.saves.map((call) => call.args.expectedDraft)).toEqual([101]);
});

test("a meet whose draft was deleted earlier opens without warning about edits it doesn't have", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true });
  await routeQuery(page, "scheduleBuilder:draft", () => ({ saved: null, revision: 101 }));
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(calls.saves[0]?.args.expectedDraft).toBe(101);
});

test("edits made on a schedule that has since changed can be restored on the current one", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Ava Smith");
  const stale = "Someone else published this meet's schedule since you opened it. Open it again to see their changes.";
  await routeMutation(page, "scheduleBuilder:saveDraft", (args, route) => (args.baseVersion === calls.liveVersion ? route.fallback() : errorAnswer("Server Error", { status: 409, error: stale })));
  calls.liveVersion = "pub_2";
  const save = page.getByRole("button", { name: "Save Draft" });
  await save.click();
  await expect(page.getByRole("alert")).toContainText(stale);
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");

  await page.reload();
  await expect(page.getByRole("alert")).toContainText("before this meet’s schedule last changed");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  const restore = page.getByRole("button", { name: "Restore My Edits" });
  await moveToSession2(page, "Laney Johnson");
  await expect(restore).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(restore).toBeVisible();
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("before this meet’s schedule last changed");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  await restore.click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
  await expect(restore).toHaveCount(0);
  await save.click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(calls.saves.map((call) => call.args)).toMatchObject([{ base: "published", baseVersion: "pub_2", edits: [moved("2|ava smith")] }]);
});

test("a saved draft chosen over this browser's schedule can be restored after the meet's schedule changed", async ({ page }) => {
  const calls = await mockBuilder(page, { published: true });
  calls.liveVersion = "pub_2";
  calls.draft = savedDraft([moved("1|laney johnson")], 100, defaultOptions, { base: "published", baseVersion: "pub_1" });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Ava Smith");
  await calls.signIn();
  await page.getByRole("button", { name: "Open Saved Draft" }).click();
  await page.getByRole("button", { name: "Restore My Edits" }).click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
});

test("edits that are already live are not offered again when their publish went unanswered", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true, organizer: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Ava Smith");
  await routeMutation(page, "schedulePublications:publish", async (_, route) => route.abort());
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("region", { name: "Publish to MeetCal" }).getByRole("alert")).toBeVisible();
  calls.liveVersion = "pub_2";
  calls.source = { options: defaultOptions, edits: [moved("2|ava smith")], basis: { base: "published", baseVersion: "pub_1" } };
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("before this meet’s schedule last changed");
  await expect(page.getByTestId("schedule-board")).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore My Edits" })).toHaveCount(0);
});

async function editsLeftBehind(page: Page, otherDraftMadeOn: string) {
  const calls = await mockBuilder(page, { signedIn: true, published: true, organizer: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Ava Smith");
  calls.liveVersion = "pub_2";
  calls.draft = savedDraft([moved("1|laney johnson")], 200, defaultOptions, { base: "published", baseVersion: otherDraftMadeOn });
  return calls;
}

test("two copies set aside by a changed schedule are both reachable, and saving asks before replacing the other browser's draft", async ({ page }) => {
  const calls = await editsLeftBehind(page, "pub_1");
  await routeMutation(page, "scheduleBuilder:saveDraft", (args, route) => (args.expectedDraft === 200 ? route.fallback() : errorAnswer("Server Error", { status: 409, code: "draft_changed", error: "Draft changed" })));
  await page.reload();
  const restore = page.getByRole("button", { name: "Restore My Edits" });
  const choice = page.getByRole("alertdialog", { name: "Which Schedule Do You Want to Keep?" });
  await restore.click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await choice.getByRole("button", { name: "Open Saved Draft" }).click();
  expect(calls.saves).toEqual([]);
  await restore.click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
});

test("an edit undone beside set-aside work leaves the draft another browser saved in place", async ({ page }) => {
  const calls = await editsLeftBehind(page, "pub_2");
  await page.reload();
  const restore = page.getByRole("button", { name: "Restore My Edits" });
  await expect(restore).toBeVisible();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await moveToSession2(page, "Ava Smith");
  await expect(restore).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(restore).toBeVisible();
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("your saved draft made on it was opened instead");
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  await expect(restore).toBeVisible();
  expect(calls.saves).toEqual([]);
});

test("saving the current schedule over a draft made on an older one keeps that draft's edits to restore", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true });
  calls.liveVersion = "pub_2";
  calls.draft = savedDraft([moved("1|laney johnson")], 100, defaultOptions, { base: "published", baseVersion: "pub_1" });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const restore = page.getByRole("button", { name: "Restore My Edits" });
  await expect(restore).toBeVisible();
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(calls.saves.map((call) => call.args)).toMatchObject([{ baseVersion: "pub_2", edits: [], expectedDraft: 100 }]);
  calls.draft = savedDraft([], 101, defaultOptions, { base: "published", baseVersion: "pub_2" });
  await page.reload();
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
  await restore.click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
});

test("publishing the opened schedule keeps the edits set aside beside it", async ({ page }) => {
  const calls = await editsLeftBehind(page, "pub_2");
  await routeMutation(page, "schedulePublications:publish", () => {
    calls.liveVersion = "pub_3";
    calls.source = { options: defaultOptions, edits: [moved("1|laney johnson")], basis: { base: "published", baseVersion: "pub_2" } };
    return { status: "live", sessions: 2, athletes: 3, version: "pub_3" };
  });
  await page.reload();
  const restore = page.getByRole("button", { name: "Restore My Edits" });
  await expect(restore).toBeVisible();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect.poll(() => calls.previews.at(-1)?.args.edits).toEqual([]);
  await expect(restore).toBeVisible();
  await page.reload();
  await restore.click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  expect(calls.previews.at(-1)?.args.edits).toEqual([moved("2|ava smith")]);
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect.poll(() => calls.saves.map((call) => call.args.baseVersion)).toEqual(["pub_3"]);
});

test("a schedule saved after the meet's version moved is not taken for unsaved work", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  await loadAndBuild(page);
  await moveToSession2(page, "Laney Johnson");
  calls.clearedVersion = "pub_2";
  await page.reload();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(JSON.parse((await keptWork(page)) ?? "null")).toMatchObject({ unsaved: false });
});

test("signing in keeps offering the edits a changed schedule set aside, and an untouched schedule asks nothing", async ({ page }) => {
  const calls = await mockBuilder(page, { published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Ava Smith");
  calls.liveVersion = "pub_2";
  await page.reload();
  const restore = page.getByRole("button", { name: "Restore My Edits" });
  await expect(restore).toBeVisible();
  calls.draft = savedDraft([moved("1|laney johnson")], 100, defaultOptions, { base: "published", baseVersion: "pub_2" });
  await calls.signIn();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await restore.click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
});

test("a saved schedule with no newer edits in the browser is deleted at once", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  await loadAndBuild(page);
  await moveToSession2(page, "Laney Johnson");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  await deleteWithoutBeingAsked(page);
  expect(calls.deletes).toHaveLength(1);
  expect(await keptWork(page)).toBeNull();
});

test("signing in on an open meet opens its saved draft when nothing was built here", async ({ page }) => {
  const calls = await mockBuilder(page);
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now() - 60_000);
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await expect(page.getByRole("button", { name: "Build Schedule" })).toBeVisible();
  await calls.signIn();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect.poll(() => calls.saves.map((call) => call.args.edits)).toEqual([[moved("1|laney johnson")]]);
});

const DRAFT_WAITS = "Your saved draft can’t be opened or replaced until you build the options you changed, or change them back.";
const NEWER_DRAFT = "A newer version of this meet’s schedule was published, so your saved draft made on it was opened instead of the changes you made here.";

test("signing in with options typed but not built leaves them, says the draft waits, and asks once they are built", async ({ page }) => {
  const calls = await mockBuilder(page);
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now() - 60_000);
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const minutes = page.getByLabel("Session Length (Minutes)");
  await minutes.fill("90");
  await calls.signIn();
  await expect(page.getByText(DRAFT_WAITS)).toBeVisible();
  await expect(minutes).toHaveValue("90");
  await expect(page.getByTestId("schedule-board")).toHaveCount(0);
  await expectAccessible(page, { include: ".builder-page" });
  await page.getByRole("button", { name: "Build Schedule" }).click();
  await expect(page.getByRole("alertdialog", { name: "Which Schedule Do You Want to Keep?" })).toBeVisible();
  await expect(page.getByText(DRAFT_WAITS)).toHaveCount(0);
});

test("a waiting draft opens once the typed options are changed back", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now() + 60_000);
  const draft = await holdDraft(page);
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("Could not load your saved draft");
  const minutes = page.getByLabel("Session Length (Minutes)");
  await minutes.fill("90");
  draft.unreachable = false;
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByText(DRAFT_WAITS)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save Draft" })).toBeDisabled();
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
  await minutes.fill("120");
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(page.getByText(DRAFT_WAITS)).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("signing in opens a draft made on a schedule published since this page loaded", async ({ page }) => {
  const calls = await mockBuilder(page, { published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Ava Smith");
  calls.liveVersion = "pub_2";
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now(), defaultOptions, { base: "published", baseVersion: "pub_2" });
  await calls.signIn();
  await expect(page.getByRole("alert")).toHaveText(NEWER_DRAFT);
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect.poll(() => calls.saves.map((call) => call.args)).toMatchObject([{ base: "published", baseVersion: "pub_2" }]);
});

test("a schedule built while a draft on a newer one waits is replaced by it, and the page says so", async ({ page }) => {
  const calls = await mockBuilder(page, { published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await page.getByLabel("Session Length (Minutes)").fill("90");
  calls.liveVersion = "pub_2";
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now(), defaultOptions, { base: "published", baseVersion: "pub_2" });
  await calls.signIn();
  await expect(page.getByRole("alert")).toHaveText(DRAFT_WAITS);
  await page.getByRole("button", { name: "Rebuild From Scratch" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Rebuild From Scratch" }).click();
  await expect(page.getByRole("alert")).toHaveText(NEWER_DRAFT);
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
});

test("a draft opens at once over untouched published options the form would refuse", async ({ page }) => {
  const calls = await mockBuilder(page, { published: true, platforms: ["Red", "red"] });
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now(), defaultOptions, { base: "published", baseVersion: "pub_1" });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
  await calls.signIn();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("signing in on an open meet with work of its own asks which schedule to keep before the draft can be replaced", async ({ page }) => {
  const calls = await mockBuilder(page);
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now() - 60_000);
  await loadAndBuild(page);
  await moveToSession2(page, "Ava Smith");
  await calls.signIn();
  const ask = page.getByRole("alertdialog", { name: "Which Schedule Do You Want to Keep?" });
  await expect(ask.getByRole("button", { name: "Keep This Schedule" })).toBeFocused();
  await expect(ask).toHaveAccessibleDescription(/^You saved a draft of this meet on .* replaces the draft when you save\.$/);
  await expect(page.locator(".builder-editing")).toHaveAttribute("inert", "");
  await expectAccessible(page, { include: ".builder-page" });

  await page.reload();
  await expect(page.getByTestId("schedule-board")).toBeVisible();
  await calls.signIn();
  await ask.getByRole("button", { name: "Keep This Schedule" }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Build Again" })).toBeFocused();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  expect(calls.saves).toEqual([]);

  calls.draft = savedDraft([moved("1|laney johnson")], Date.now());
  await page.reload();
  await expect(page.getByTestId("schedule-board")).toBeVisible();
  await calls.signIn();
  await ask.getByRole("button", { name: "Open Saved Draft" }).click();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  expect(await keptWork(page)).toBeNull();
});

test("a draft that can't be read can't be replaced until it is", async ({ page }) => {
  const calls = await mockBuilder(page);
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now() - 60_000);
  let unreachable = true;
  await routeQuery(page, "scheduleBuilder:draft", (_args, route) => (unreachable ? errorAnswer("Server Error") : route.fallback()));
  await loadAndBuild(page);
  await calls.signIn();
  await expect(page.getByRole("alert")).toContainText("Could not load your saved draft");
  await expect(page.getByRole("button", { name: "Save Draft" })).toBeDisabled();
  unreachable = false;
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByRole("alertdialog", { name: "Which Schedule Do You Want to Keep?" })).toBeVisible();
});

async function holdDraft(page: Page) {
  const draft = { unreachable: true };
  await routeQuery(page, "scheduleBuilder:draft", (_args, route) => (draft.unreachable ? errorAnswer("Server Error") : route.fallback()));
  return draft;
}

async function publishLive(page: Page) {
  const publish = page.getByRole("region", { name: "Publish to MeetCal" });
  await publish.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(publish.getByRole("heading", { name: "Live on MeetCal" })).toBeVisible();
}

test("publishing waits for an unread draft and keeps later edits over the older draft on reload", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true, organizer: true });
  calls.draft = savedDraft([moved("2|ava smith")], Date.now() - 60_000, defaultOptions, { base: "published", baseVersion: "pub_1" });
  const draft = await holdDraft(page);
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await expect(page.getByRole("alert")).toContainText("Could not load your saved draft");
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
  draft.unreachable = false;
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(sessionCard(page, 2)).toContainText("Ava Smith");
  await page.getByRole("button", { name: "Undo" }).click();
  await publishLive(page);
  await moveToSession2(page, "Laney Johnson");
  await page.reload();
  await expect(page.getByRole("button", { name: "Save Draft" })).toBeEnabled();
  await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
  await expect(sessionCard(page, 1)).toContainText("Ava Smith");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("a schedule published live opens again on what was published, and its older draft is deleted at once", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true, organizer: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await moveToSession2(page, "Laney Johnson");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
  await publishLive(page);
  await page.reload();
  await expect(page.getByTestId("schedule-board")).toBeVisible();
  await expect(page.getByText("was made before this meet’s schedule last changed")).toHaveCount(0);
  expect(calls.previews.at(-1)?.args).toMatchObject({ base: "published", edits: [] });
  await deleteWithoutBeingAsked(page);
  expect(calls.deletes).toHaveLength(1);
});

test("a reconnect that reads the draft keeps options typed but not built, and asks once they are", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true });
  calls.draft = savedDraft([moved("1|laney johnson")], Date.now() - 60_000);
  const draft = await holdDraft(page);
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  await expect(page.getByRole("alert")).toContainText("Could not load your saved draft");
  const minutes = page.getByLabel("Session Length (Minutes)");
  await minutes.fill("90");
  draft.unreachable = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("alert")).toHaveText(DRAFT_WAITS);
  await expect(minutes).toHaveValue("90");
  await expect(page.getByTestId("schedule-board")).toHaveCount(0);
  await page.getByRole("button", { name: "Build Schedule" }).click();
  const ask = page.getByRole("alertdialog", { name: "Which Schedule Do You Want to Keep?" });
  await ask.getByRole("button", { name: "Keep This Schedule" }).click();
  await expect(minutes).toHaveValue("90");
  expect(calls.saves).toEqual([]);
});

test("an unread draft's error stays off the printed schedule", async ({ page }) => {
  await mockBuilder(page, { signedIn: true, published: true });
  await holdDraft(page);
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const error = page.getByText("Could not load your saved draft");
  await expect(error).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("schedule-board")).toBeVisible();
  await expect(error).toBeHidden();
  await expect(page.getByRole("button", { name: "Try Again" })).toBeHidden();
});

test("a Sport80 check that comes too soon is announced while the schedule reloads", async ({ page }) => {
  await mockBuilder(page, { published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const changes = page.getByRole("region", { name: "Sport80 Changes" });
  await expect(changes).toContainText("1 new athlete isn’t placed");
  const checkedAt = Date.UTC(2026, 10, 12, 17, 30);
  await routeAction(page, "scheduleBuilderLoad:load", () => ({ meet: MEET, refreshed: false, checkedAt, nextCheckAt: checkedAt + 10 * 60 * 1000 }));
  const release = await holdPreviews(page);
  await changes.getByRole("button", { name: "Check Sport80 Now" }).click();
  const announcement = changes.getByText("a few minutes ago. Check again after");
  await expect(announcement).toHaveRole("status");
  expect(await announcement.evaluate((element) => element.closest("[inert]") !== null), "the announcement is inert").toBe(false);
  await expect(changes.locator(".builder-change-lists")).toHaveAttribute("inert", "");
  release();
  await expect(changes.locator(".builder-change-lists")).not.toHaveAttribute("inert");
});

for (const minutes of [-5, 5]) {
  test(`with the computer's clock ${minutes} minutes off, a reload keeps edits made after Save Draft and opens a newer draft from elsewhere`, async ({ page }) => {
    await page.addInitScript((skew) => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + skew;
    }, minutes * 60_000);
    const calls = await mockBuilder(page, { signedIn: true });
    await loadAndBuild(page);
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
    await moveToSession2(page, "Laney Johnson");
    await page.reload();
    await expect(sessionCard(page, 2)).toContainText("Laney Johnson");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeDisabled();
    calls.draft = savedDraft([moved("2|ava smith")], Date.now());
    await page.reload();
    await expect(sessionCard(page, 2)).toContainText("Ava Smith");
    await expect(sessionCard(page, 1)).toContainText("Laney Johnson");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });
}

test("a second press of Add before the preview answers adds the lifter once", async ({ page }) => {
  const calls = await mockBuilder(page, { published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const changes = page.getByRole("region", { name: "Sport80 Changes" });
  const add = changes.getByRole("button", { name: "Ella Late: Add to Session 1 · Red" });
  await expect(add).toBeVisible();
  const release = await holdPreviews(page);
  await add.evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(changes.locator(".builder-change-lists")).toHaveAttribute("inert", "");
  release();
  await expect(sessionCard(page, 1)).toContainText("Ella Late");
  await expect(changes.locator(".builder-change-lists")).not.toHaveAttribute("inert");
  expect(calls.previews.at(-1)?.args.edits).toEqual([{ kind: "addAthlete", athlete: "9|ella late", toSession: 1, toPlatform: "Red" }]);
});

test("a published meet opens on its schedule, folds in Sport80's changes, and asks before rebuilding from scratch", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const changes = page.getByRole("region", { name: "Sport80 Changes" });
  await expect(changes).toContainText("1 new athlete isn’t placed, so they stay off the start list when you publish.");
  await expect(changes).toContainText("1 athlete is marked on the board.");
  await expect(changes).toContainText("Last Checked");
  expect(calls.previews.at(-1)?.args).toEqual({ meet: MEET, options: defaultOptions, edits: [], base: "published" });
  await expect(sessionCard(page, 1).locator("li", { hasText: "Ava Smith" })).toContainText("No Longer on Sport80");

  await changes.getByRole("button", { name: "Ella Late: Add to Session 1 · Red" }).click();
  await expect(sessionCard(page, 1)).toContainText("Ella Late");
  await expect(changes).toContainText("Every new athlete is placed.");
  await page.getByRole("button", { name: "Ava Smith: Remove" }).click();
  await expect(sessionCard(page, 1)).not.toContainText("Ava Smith");
  await expect(changes).toContainText("1 athlete comes off the start list when you publish.");
  expect(calls.previews.at(-1)?.args.edits).toEqual([
    { kind: "addAthlete", athlete: "9|ella late", toSession: 1, toPlatform: "Red" },
    { kind: "removeAthlete", athlete: "2|ava smith", fromSession: 1, fromPlatform: "Red", occurrence: 0 },
  ]);

  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await changes.getByRole("button", { name: "Ella Late: Add To…" }).click();
  await page.getByRole("group", { name: "Add To…" }).getByRole("button", { name: "Session 2 · Red" }).click();
  await expect(sessionCard(page, 2)).toContainText("Ella Late");
  expect(calls.previews.at(-1)?.args.edits).toEqual([{ kind: "addAthlete", athlete: "9|ella late", toSession: 2, toPlatform: "Red" }]);

  await changes.getByRole("button", { name: "Check Sport80 Now" }).click();
  await expect.poll(() => calls.loads.map((call) => call.args)).toEqual([{ url: MEET_PAGE_URL }]);
  await expect(changes.getByRole("button", { name: "Check Sport80 Now" })).toBeEnabled();
  const previewsAfterCheck = calls.previews.length;
  const lastChecked = await changes.getByText(/^Last Checked/).innerText();
  await routeAction(page, "scheduleBuilderLoad:load", () => {
    calls.sport80.checkedAt = Date.UTC(2026, 10, 12, 17, 30);
    return wireRow("scheduleBuilderLoad:load", {
      meet: MEET,
      refreshed: false,
      checkedAt: calls.sport80.checkedAt,
      nextCheckAt: calls.sport80.checkedAt + 10 * 60 * 1000,
    });
  });
  await changes.getByRole("button", { name: "Check Sport80 Now" }).click();
  await expect(changes.getByRole("status")).toContainText("a few minutes ago. Check again after");
  await expect(changes.getByText(/^Last Checked/)).not.toHaveText(lastChecked);
  expect(calls.previews.length).toBeGreaterThan(previewsAfterCheck);

  const publish = page.getByRole("region", { name: "Publish to MeetCal" });
  await publish.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(publish.getByRole("heading", { name: "Sent for Review" })).toBeVisible();
  expect(calls.publishes.at(-1)?.args).toMatchObject({ base: "published", baseVersion: "pub_1", edits: [{ kind: "addAthlete", athlete: "9|ella late", toSession: 2, toPlatform: "Red" }] });

  await page.getByRole("button", { name: "Rebuild From Scratch" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Rebuild From Scratch?" });
  await expect(confirm).toContainText(
    "Rebuilding from scratch regroups the start list, with Sport80’s new athletes added and the athletes it no longer lists taken off, and replaces the published sessions when you publish. It also discards your edit.",
  );
  await confirm.getByRole("button", { name: "Keep Editing" }).click();
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: "Rebuild From Scratch" }).click();
  await page.getByRole("alertdialog", { name: "Rebuild From Scratch?" }).getByRole("button", { name: "Rebuild From Scratch" }).click();
  await expect.poll(() => calls.previews.at(-1)?.args).toEqual({ meet: MEET, options: defaultOptions, edits: [], base: "entries" });
  await expect(changes).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Build Again" })).toBeVisible();
});

test("a Sport80 check still on its way when the schedule is rebuilt brings the new entries in", async ({ page }) => {
  const calls = await mockBuilder(page, { signedIn: true, published: true });
  await openApp(page, "/schedule-builder?meet=Turkey%20Cup");
  const changes = page.getByRole("region", { name: "Sport80 Changes" });
  const { held, release } = heldAnswer();
  await routeAction(page, "scheduleBuilderLoad:load", async (_args, route) => {
    await held;
    await route.fallback();
  });
  await changes.getByRole("button", { name: "Check Sport80 Now" }).click();
  await expect(changes.getByRole("button", { name: "Checking…" })).toBeDisabled();
  await page.getByRole("button", { name: "Rebuild From Scratch" }).click();
  await page.getByRole("alertdialog", { name: "Rebuild From Scratch?" }).getByRole("button", { name: "Rebuild From Scratch" }).click();
  await expect(changes).toHaveCount(0);
  await expect.poll(() => calls.previews.at(-1)?.args.base).toBe("entries");
  const previewsBeforeTheAnswer = calls.previews.length;
  release();
  await expect.poll(() => calls.previews.length).toBeGreaterThan(previewsBeforeTheAnswer);
});

test("the built schedule has no detectable accessibility violations", async ({ page }) => {
  await mockBuilder(page);
  await loadAndBuild(page);
  await page.getByRole("button", { name: "Laney Johnson: Move To…" }).click();
  await expectAccessible(page, { include: ".builder-page" });
});

test("the header links to the Schedule Builder for everyone", async ({ page }) => {
  await mockAuth(page, { signedIn: false });
  await page.goto("/");
  await expect(page.locator('header a[href="/schedule-builder"]')).toHaveCount(2);
});
