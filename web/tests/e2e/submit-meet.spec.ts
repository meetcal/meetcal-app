import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { errorAnswer, mockAuth, routeMutation, valueAnswer } from "./support/api";

type Call = { args: Record<string, unknown>; authorization: string | undefined };
type Upload = { token: string; contentType: string | undefined; body: string };

const UPLOAD_URL = "https://disciplined-hare-790.convex.cloud/api/storage/upload";

async function mockSubmissions(
  page: Page,
  { submit = 200, submitError = "", holdUpload = "" } = {},
) {
  const calls = { uploadUrls: [] as Call[], uploads: [] as Upload[], submits: [] as Call[] };
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  await routeMutation(page, "meetSubmissions:generateUploadUrl", (route, args) => {
    calls.uploadUrls.push({ args, authorization: route.request().headers().authorization });
    return route.fulfill(valueAnswer({ uploadUrl: `${UPLOAD_URL}?token=t${calls.uploadUrls.length}` }));
  });
  await page.route(`${UPLOAD_URL}?**`, async (route) => {
    const request = route.request();
    const cors = { "access-control-allow-origin": "*" };
    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: { ...cors, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" },
      });
      return;
    }
    const token = new URL(request.url()).searchParams.get("token") ?? "";
    calls.uploads.push({ token, contentType: request.headers()["content-type"], body: request.postData() ?? "" });
    if (token === holdUpload) await held;
    await route.fulfill({ contentType: "application/json", headers: cors, body: JSON.stringify({ storageId: `storage_${token}` }) });
  });
  await routeMutation(page, "meetSubmissions:submit", (route, args) => {
    calls.submits.push({ args, authorization: route.request().headers().authorization });
    if (submit !== 200) return route.fulfill(errorAnswer("Server Error", { status: submit, error: submitError }));
    return route.fulfill(valueAnswer({ submitted: true }));
  });
  return { calls, release: () => release() };
}

const files = (page: Page) => page.locator("#submit-files");
const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Send us a meet" });

async function fillMeet(page: Page, end = "2026-11-15") {
  await page.getByLabel("Meet name").fill("  Ohio Open  ");
  await page.getByLabel("Start date").fill("2026-11-14");
  if (end) await page.getByLabel(/End date/).fill(end);
}

const pdf = { name: "schedule.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-schedule") };
const sheet = { name: "start list.csv", mimeType: "text/csv", buffer: Buffer.from("name,session\nA,1") };

test("signed out, the page asks for sign-in instead of the form", async ({ page }) => {
  await mockAuth(page, { signedIn: false });
  const { calls } = await mockSubmissions(page);

  await page.goto("/submit-meet");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in to continue" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __authMock: { signInMounts: unknown[] } }).__authMock.signInMounts.length)).toBeGreaterThan(0);
  await expect(page.getByLabel("Meet name")).toHaveCount(0);
  await expect(page.getByText(/subscription-only/i)).toHaveCount(0);
  expect(calls.uploadUrls).toEqual([]);
});

test("the header links to the page in the desktop and the mobile menu", async ({ page, isMobile }) => {
  await page.goto("/");
  await expect(page.locator('header a[href="/submit-meet"]')).toHaveCount(2);
  if (isMobile) {
    await page.getByLabel("Open navigation menu").click();
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Submit a Meet" }).click();
  } else {
    await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Submit a Meet" }).click();
  }
  await expect(page).toHaveURL(/\/submit-meet$/);
});

test("a meet uploads each file in turn, then submits", async ({ page }) => {
  await mockAuth(page);
  const { calls, release } = await mockSubmissions(page, { holdUpload: "t2" });

  await page.goto("/submit-meet");
  await expect(heading(page)).toBeVisible();
  await fillMeet(page);
  await files(page).setInputFiles([pdf, sheet]);
  const list = page.getByRole("list", { name: "Chosen files" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list).toContainText("schedule.pdf");
  await expect(list).toContainText("start list.csv");

  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("status")).toHaveText("Uploading 2 of 2…");
  await expect(page.getByRole("button", { name: "Sending…" })).toBeDisabled();
  expect(calls.uploadUrls).toHaveLength(2);
  release();

  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(calls.uploadUrls.map(({ authorization }) => authorization)).toEqual(["Bearer token_user_ci", "Bearer token_user_ci"]);
  expect(calls.uploads).toEqual([
    { token: "t1", contentType: "application/pdf", body: "%PDF-schedule" },
    { token: "t2", contentType: "text/csv", body: "name,session\nA,1" },
  ]);
  expect(calls.submits).toEqual([
    {
      authorization: "Bearer token_user_ci",
      args: {
        meetName: "Ohio Open",
        startDate: "2026-11-14",
        endDate: "2026-11-15",
        contactEmail: "user_ci@example.com",
        files: [
          { storageId: "storage_t1", name: "schedule.pdf" },
          { storageId: "storage_t2", name: "start list.csv" },
        ],
      },
    },
  ]);

  await page.getByRole("button", { name: "Send another meet" }).click();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByLabel("Meet name")).toHaveValue("");
  await expect(page.getByRole("list", { name: "Chosen files" })).toHaveCount(0);
});

test("leaving the page during an upload stops the submission and the site keeps working", async ({ page }) => {
  await mockAuth(page);
  const { calls, release } = await mockSubmissions(page, { holdUpload: "t1" });
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));

  await page.goto("/submit-meet");
  await expect(heading(page)).toBeVisible();
  await fillMeet(page);
  await files(page).setInputFiles([pdf, sheet]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("status")).toHaveText("Uploading 1 of 2…");
  await expect.poll(() => calls.uploads.length).toBe(1);
  await page.evaluate(() => Object.assign(window, { __sameDocument: true }));

  const footer = page.getByRole("contentinfo");
  await footer.getByRole("link", { name: "Terms of Use" }).click();
  await expect(page).toHaveURL(/\/terms$/);
  release();
  const longEnoughForTheHeldUploadToFinishMs = 500;
  await page.waitForTimeout(longEnoughForTheHeldUploadToFinishMs);

  await footer.getByRole("link", { name: "Privacy Policy" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
  expect(pageErrors).toEqual([]);
  expect(calls.uploadUrls).toHaveLength(1);
  expect(calls.submits).toEqual([]);
});

test("an upload is cancelled once it has sent nothing for two minutes, not while it is still within them", async ({ page }) => {
  await page.clock.install();
  await mockAuth(page);
  const { calls, release } = await mockSubmissions(page, { holdUpload: "t1" });

  await page.goto("/submit-meet");
  await expect(heading(page)).toBeVisible();
  await fillMeet(page);
  await files(page).setInputFiles([pdf]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect.poll(() => calls.uploads.length).toBe(1);

  await page.clock.runFor(110_000);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.clock.runFor(15_000);
  await expect(page.getByRole("alert")).toContainText("took too long");
  release();
  expect(calls.submits).toEqual([]);
});

test("the end date is optional and goes as null", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);

  await page.goto("/submit-meet");
  await fillMeet(page, "");
  await files(page).setInputFiles(pdf);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(calls.submits[0].args.endDate).toBeNull();
});

test("the form is checked before anything uploads", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);
  const submit = page.getByRole("button", { name: "Submit meet" });
  const alert = page.getByRole("alert");

  await page.goto("/submit-meet");
  await submit.click();
  await expect(alert).toHaveText("Enter the meet’s name.");

  await fillMeet(page, "2026-11-13");
  await submit.click();
  await expect(alert).toHaveText("The end date can’t be before the start date.");

  await page.getByLabel(/End date/).fill("2026-11-15");
  await submit.click();
  await expect(alert).toHaveText("Add at least one schedule or start list.");

  await files(page).setInputFiles([pdf, { name: "results.zip", mimeType: "application/zip", buffer: Buffer.from("zip") }]);
  const zip = page.getByRole("listitem").filter({ hasText: "results.zip" });
  await expect(zip).toContainText("Only PDFs, photos, spreadsheets and Word documents can be sent");
  await submit.click();
  await expect(alert).toHaveText("results.zip: Only PDFs, photos, spreadsheets and Word documents can be sent.");
  expect(calls.uploadUrls).toEqual([]);

  await page.getByRole("button", { name: "Remove results.zip" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await submit.click();
  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(calls.uploadUrls).toHaveLength(1);
});

test("a refused submission shows why and keeps the form filled", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page, { submit: 429, submitError: "at most 5 meet submissions a day" });

  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles(pdf);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toHaveText("At most 5 meet submissions a day. Please try again tomorrow.");
  await expect(page.getByLabel("Meet name")).toHaveValue("  Ohio Open  ");
  await expect(page.getByLabel("Start date")).toHaveValue("2026-11-14");
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Submit meet" })).toBeEnabled();
  expect(calls.submits).toHaveLength(1);
});

test("correcting a refused submission sends the files already uploaded", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);
  const submits: Record<string, unknown>[] = [];
  await routeMutation(page, "meetSubmissions:submit", (route, args) => {
    submits.push(args);
    return route.fulfill(submits.length === 1 ? errorAnswer("Server Error", { status: 400, error: "end date is before the start date" }) : valueAnswer({ submitted: true }));
  });

  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles([pdf, sheet]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toHaveText("End date is before the start date");
  await page.getByLabel(/End date/).fill("2026-11-16");
  await page.getByRole("button", { name: "Submit meet" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(calls.uploads.map(({ token }) => token)).toEqual(["t1", "t2"]);
  expect(submits[1]).toMatchObject({ endDate: "2026-11-16", files: submits[0]?.files });
});

test("a refused form sent again after its uploads were deleted uploads its files again and sends the meet", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);
  const submits: Record<string, unknown>[] = [];
  const refusals = [
    { status: 429, error: "at most 5 meet submissions a day" },
    { status: 400, error: "file not uploaded: schedule.pdf", code: "not_uploaded" },
  ];
  await routeMutation(page, "meetSubmissions:submit", (route, args) => {
    const refusal = refusals[submits.length];
    submits.push(args);
    return route.fulfill(refusal ? errorAnswer("Server Error", refusal) : valueAnswer({ submitted: true }));
  });

  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles([pdf]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toHaveText("At most 5 meet submissions a day. Please try again tomorrow.");
  await page.getByRole("button", { name: "Submit meet" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(calls.uploads.map(({ token }) => token)).toEqual(["t1", "t2"]);
  expect(submits.map(({ files }) => files)).toEqual(["t1", "t1", "t2"].map((token) => [{ storageId: `storage_${token}`, name: "schedule.pdf" }]));
});

test("files the server says it never got are reported once, not uploaded forever", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);
  await routeMutation(page, "meetSubmissions:submit", (route) =>
    route.fulfill(errorAnswer("Server Error", { status: 400, error: "file not uploaded: schedule.pdf", code: "not_uploaded" })),
  );

  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles([pdf]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toHaveText("File not uploaded: schedule.pdf");
  expect(calls.uploads).toHaveLength(1);
});

async function submitAndLoseTheAnswer(page: Page) {
  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles([pdf]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toContainText("MeetCal couldn't be reached");
}

test("a retry the server answers with its already-submitted code counts as sent, whatever the words", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);
  let submits = 0;
  await routeMutation(page, "meetSubmissions:submit", (route) => {
    submits += 1;
    if (submits === 1) return route.abort("failed");
    return route.fulfill(errorAnswer("Server Error", { status: 400, error: "that file is in another submission", code: "already_submitted" }));
  });

  await submitAndLoseTheAnswer(page);
  await page.getByRole("button", { name: "Submit meet" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(submits).toBe(2);
  expect(calls.uploadUrls).toHaveLength(1);
});

test("a retry corrected after a lost answer uploads its files again and sends the meet as new", async ({ page }) => {
  await mockAuth(page);
  const { calls } = await mockSubmissions(page);
  const stored: Record<string, unknown>[] = [];
  const claimed = new Set<string>();
  await routeMutation(page, "meetSubmissions:submit", (route, args) => {
    const sent = args.files as { storageId: string; name: string }[];
    const taken = sent.find(({ storageId }) => claimed.has(storageId));
    if (taken) return route.fulfill(errorAnswer("Server Error", { status: 400, error: `file already submitted: ${taken.name}`, code: "already_submitted" }));
    sent.forEach(({ storageId }) => claimed.add(storageId));
    stored.push(args);
    return stored.length === 1 ? route.abort("failed") : route.fulfill(valueAnswer({ submitted: true }));
  });

  await submitAndLoseTheAnswer(page);
  await page.getByLabel(/End date/).fill("2026-11-16");
  await files(page).setInputFiles([sheet]);
  await page.getByRole("button", { name: "Submit meet" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Thanks! We’ll add it soon." })).toBeVisible();
  expect(calls.uploads.map(({ token }) => token)).toEqual(["t1", "t2", "t3"]);
  expect(stored).toHaveLength(2);
  expect(stored[1]).toMatchObject({
    endDate: "2026-11-16",
    files: [
      { storageId: "storage_t2", name: "schedule.pdf" },
      { storageId: "storage_t3", name: "start list.csv" },
    ],
  });
});

test("a first try the server answers with its already-submitted code shows why", async ({ page }) => {
  await mockAuth(page);
  await mockSubmissions(page);
  await routeMutation(page, "meetSubmissions:submit", (route) =>
    route.fulfill(errorAnswer("Server Error", { status: 400, error: "file already submitted: schedule.pdf", code: "already_submitted" })),
  );

  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles([pdf]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toHaveText("File already submitted: schedule.pdf");
  await expect(page.getByLabel("Meet name")).toHaveValue("  Ohio Open  ");
});

test("a session the server refuses says to sign in again, as /link does", async ({ page }) => {
  await mockAuth(page);
  await mockSubmissions(page);
  await routeMutation(page, "meetSubmissions:generateUploadUrl", (route) => route.fulfill(errorAnswer("Server Error", { status: 401, error: "unauthorized" })));
  await page.goto("/submit-meet");
  await fillMeet(page);
  await files(page).setInputFiles([pdf]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toHaveText("MeetCal couldn't confirm you're signed in; please sign in again");
});

test("the form has no serious accessibility violations", async ({ page }) => {
  await mockAuth(page);
  await mockSubmissions(page);
  await page.goto("/submit-meet");
  await expect(heading(page)).toBeVisible();
  await files(page).setInputFiles([pdf, { name: "results.zip", mimeType: "application/zip", buffer: Buffer.from("zip") }]);
  await page.getByRole("button", { name: "Submit meet" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const material = results.violations.filter(({ impact }) => impact === "serious" || impact === "critical");
  expect(material).toEqual([]);
});

test("the form fits a small phone", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only layout assertion");
  await mockAuth(page);
  await mockSubmissions(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/submit-meet");
  await expect(heading(page)).toBeVisible();
  await files(page).setInputFiles({ ...pdf, name: `${"a-very-long-file-name-".repeat(6)}.pdf` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  const remove = await page.getByRole("button", { name: /^Remove / }).boundingBox();
  expect(remove?.height).toBeGreaterThanOrEqual(44);
});
