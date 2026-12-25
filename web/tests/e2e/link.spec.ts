import { expect, test, type Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility";
import { errorAnswer, mockAuth, routeMutation, routeQuery } from "./support/api";

type Call = { args: Record<string, unknown>; authorization: string | undefined };

const MINUTE = 60_000;

function pendingLogin(deviceName = "Maddisen’s MacBook Pro", requestedMinutesAgo = 2) {
  const createdAt = Date.now() - requestedMinutesAgo * MINUTE;
  return { deviceName, createdAt, expiresAt: createdAt + 10 * MINUTE };
}

async function mockDeviceLogin(
  page: Page,
  { describe = pendingLogin() as ReturnType<typeof pendingLogin> | null, approve = 200, deny = 200 } = {},
) {
  const calls = { describe: [] as Call[], approve: [] as Call[], deny: [] as Call[] };
  const record = (list: Call[], args: Record<string, unknown>, authorization: string | undefined) =>
    list.push({ args, authorization });

  await routeQuery(page, "deviceLogin:describe", (args, route) => {
    record(calls.describe, args, route.request().headers().authorization);
    return describe;
  });
  await routeMutation(page, "deviceLogin:approve", (args, route) => {
    record(calls.approve, args, route.request().headers().authorization);
    if (approve !== 200) {
      return errorAnswer("Server Error", { status: approve, error: "no pending login has that code" });
    }
    return { ok: true };
  });
  await routeMutation(page, "deviceLogin:deny", (args, route) => {
    record(calls.deny, args, route.request().headers().authorization);
    if (deny !== 200) {
      return errorAnswer("Server Error", { status: deny, error: "this code has expired or was already used" });
    }
    return { ok: true };
  });
  return calls;
}

const prompt = (page: Page) => page.getByRole("heading", { level: 1, name: "Sign In the MeetCal CLI?" });

test("signed out, the code waits behind the sign-in, which returns to it", async ({ page }) => {
  const { passRequests, setUser, signInMounts } = await mockAuth(page, { signedIn: false });
  const calls = await mockDeviceLogin(page);

  await page.goto("/link?code=WXYZ-BCDF");
  await expect(page.getByRole("heading", { level: 1, name: "Sign In to Continue" })).toBeVisible();
  await expect.poll(async () => (await signInMounts()).length).toBeGreaterThan(0);
  const [options] = await signInMounts();
  expect(String(options.fallbackRedirectUrl)).toMatch(/\/link\?code=WXYZ-BCDF$/);
  expect(String(options.signUpFallbackRedirectUrl)).toMatch(/\/link\?code=WXYZ-BCDF$/);
  expect(calls.describe).toEqual([]);

  await setUser("user_ci");
  await expect(prompt(page)).toBeVisible();
  await expect(page.locator(".link-device")).toHaveText("Maddisen’s MacBook Pro");
  expect(calls.describe).toEqual([{ args: { userCode: "WXYZ-BCDF" }, authorization: "Bearer token_user_ci" }]);
  expect(passRequests).toEqual([]);
});

test("a code in the link is looked up, approved, and done", async ({ page }) => {
  const { passRequests } = await mockAuth(page, { serverEntitled: false, refreshGrants: false });
  const calls = await mockDeviceLogin(page);

  await page.goto("/link?code=wxyzbcdf");
  await expect(prompt(page)).toBeVisible();
  await expect(page.locator(".link-device")).toHaveText("Maddisen’s MacBook Pro");
  await expect(page.locator(".link-details")).toContainText("“Maddisen’s MacBook Pro”");
  await expect(page.locator(".link-details")).toContainText("The name the device gave itself");
  await expect(page.locator(".link-details")).toContainText("WXYZ-BCDF");
  await expect(page.locator(".link-details")).toContainText("2 minutes ago");
  await expect(page.getByRole("note")).toContainText("Only approve if you just ran meetcal login yourself");
  expect(calls.describe.map(({ args }) => args)).toEqual([{ userCode: "WXYZ-BCDF" }]);

  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "CLI Signed In" })).toBeVisible();
  await expect(page.getByText("Done — you can return to your terminal.")).toBeVisible();
  expect(calls.approve).toEqual([{ args: { userCode: "WXYZ-BCDF" }, authorization: "Bearer token_user_ci" }]);
  expect(calls.deny).toEqual([]);
  expect(passRequests).toEqual([]);
});

test("deny tells the CLI no", async ({ page }) => {
  await mockAuth(page);
  const calls = await mockDeviceLogin(page);

  await page.goto("/link?code=WXYZ-BCDF");
  await expect(prompt(page)).toBeVisible();
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Request Denied" })).toBeVisible();
  expect(calls.deny).toEqual([{ args: { userCode: "WXYZ-BCDF" }, authorization: "Bearer token_user_ci" }]);
  expect(calls.approve).toEqual([]);
});

test("a deny the server turns down (404) shows the code expired or used, never denied", async ({ page }) => {
  await mockAuth(page);
  const calls = await mockDeviceLogin(page, { deny: 404 });

  await page.goto("/link?code=WXYZ-BCDF");
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Code Expired" })).toBeVisible();
  await expect(page.getByText("This code has expired or was already used, so it could not be denied.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Request Denied" })).toHaveCount(0);
  await expect(page.getByText(/was not signed in/)).toHaveCount(0);
  expect(calls.deny).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Sign Out All CLI Logins" })).toBeVisible();
});

test("an unknown or expired code says to run meetcal login again", async ({ page }) => {
  await mockAuth(page);
  const calls = await mockDeviceLogin(page, { describe: null });

  await page.goto("/link?code=WXYZ-BCDF");
  await expect(page.getByRole("heading", { level: 1, name: "Code Expired" })).toBeVisible();
  await expect(page.getByText("This code has expired or was already used. Run meetcal login again.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  expect(calls.approve).toEqual([]);

  await page.getByRole("link", { name: "Enter Another Code" }).click();
  await expect(page).toHaveURL(/\/link$/);
  await expect(page.getByRole("heading", { level: 1, name: "Enter Your Code" })).toBeVisible();
});

test("a code that expires before Approve says so", async ({ page }) => {
  await mockAuth(page);
  await mockDeviceLogin(page, { approve: 404 });

  await page.goto("/link?code=WXYZ-BCDF");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Code Expired" })).toBeVisible();
});

test("a code typed by hand is formatted, checked, and looked up", async ({ page }) => {
  await mockAuth(page);
  const calls = await mockDeviceLogin(page);

  await page.goto("/link");
  await expect(page.getByRole("heading", { level: 1, name: "Enter Your Code" })).toBeVisible();
  const field = page.getByLabel("Code");

  await field.pressSequentially("wxy");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter all 8 letters of the code.");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  expect(calls.describe).toEqual([]);

  await field.press("End");
  await field.pressSequentially("z bcdfg");
  await expect(field).toHaveValue("WXYZ-BCDF");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await field.press("Enter");

  await expect(page).toHaveURL(/\/link\?code=WXYZ-BCDF$/);
  await expect(prompt(page)).toBeVisible();
  expect(calls.describe.map(({ args }) => args)).toEqual([{ userCode: "WXYZ-BCDF" }]);
});

test("a typo fixed in the middle of the code keeps the caret in place", async ({ page }) => {
  await mockAuth(page);
  await page.goto("/link");
  const field = page.getByLabel("Code");
  await field.fill("wxyzbcdf");
  await expect(field).toHaveValue("WXYZ-BCDF");
  await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(2, 2));
  await field.press("q");
  await expect(field).toHaveValue("WXQY-ZBCD");
  expect(await field.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(3);
});

test("part of a code in the link is put in the field to finish", async ({ page }) => {
  await mockAuth(page);
  const calls = await mockDeviceLogin(page);

  await page.goto("/link?code=wxyz-bc");
  await expect(page.getByRole("heading", { level: 1, name: "Enter Your Code" })).toBeVisible();
  await expect(page.getByLabel("Code")).toHaveValue("WXYZ-BC");
  expect(calls.describe).toEqual([]);
});

test("a failed lookup explains itself, and Try Again looks again", async ({ page }) => {
  await mockAuth(page);
  let attempts = 0;
  await routeQuery(page, "deviceLogin:describe", (_args, route) => {
    attempts += 1;
    return attempts === 1 ? route.abort("failed") : pendingLogin();
  });

  await page.goto("/link?code=WXYZ-BCDF");
  await expect(page.getByRole("heading", { level: 1, name: "Something Went Wrong" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText(/couldn't be reached|offline/);
  await expect(page.getByRole("alert")).not.toContainText("deviceLogin");

  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(prompt(page)).toBeVisible();
  expect(attempts).toBe(2);
});

test("a session the server refuses says to sign in again", async ({ page }) => {
  await mockAuth(page);
  await routeQuery(page, "deviceLogin:describe", () => errorAnswer("Server Error", { status: 401, error: "unauthorized" }));
  await page.goto("/link?code=WXYZ-BCDF");
  await expect(page.getByRole("heading", { level: 1, name: "Something Went Wrong" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("MeetCal couldn't confirm you're signed in; please sign in again");
});

test("a failed approval keeps the request, and Try Again approves again", async ({ page }) => {
  await mockAuth(page);
  await routeQuery(page, "deviceLogin:describe", () => pendingLogin());
  let approvals = 0;
  await routeMutation(page, "deviceLogin:approve", (_args, route) => {
    approvals += 1;
    return approvals === 1 ? route.abort("failed") : { ok: true };
  });

  await page.goto("/link?code=WXYZ-BCDF");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Something Went Wrong" })).toBeVisible();
  expect(approvals).toBe(1);
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "CLI Signed In" })).toBeVisible();
  expect(approvals).toBe(2);
});

test("the request fits a small phone, with full-width touch targets", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only layout assertion");
  await mockAuth(page);
  await mockDeviceLogin(page, { describe: pendingLogin(`Claude Code on ${"a-very-long-hostname-".repeat(6)}`) });
  await page.setViewportSize({ width: 320, height: 640 });

  await page.goto("/link?code=WXYZ-BCDF");
  await expect(prompt(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  const actions = await page.locator(".link-actions").boundingBox();
  for (const name of ["Approve", "Deny"]) {
    const box = await page.getByRole("button", { name }).boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual((actions?.width ?? 0) - 1);
  }
  expect((await page.locator(".link-device").textContent())?.length).toBeLessThanOrEqual(60);
});

test("the request and the code entry have no accessibility violations", async ({ page }) => {
  await mockAuth(page);
  await mockDeviceLogin(page);
  for (const [path, heading] of [
    ["/link?code=WXYZ-BCDF", "Sign In the MeetCal CLI?"],
    ["/link", "Enter Your Code"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expectAccessible(page);
  }
});

async function mockRevokeAll(page: Page, answer?: (call: number) => "fail" | number) {
  const calls: Call[] = [];
  await routeMutation(page, "apiTokens:revokeAllCli", (args, route) => {
    calls.push({ args, authorization: route.request().headers().authorization });
    const result = answer ? answer(calls.length) : 2;
    return result === "fail" ? route.abort("failed") : { ended: result };
  });
  return calls;
}

test("sign out all CLI logins asks first, then says how many ended", async ({ page }) => {
  await mockAuth(page);
  await mockDeviceLogin(page);
  const calls = await mockRevokeAll(page);

  await page.goto("/link?code=WXYZ-BCDF");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "CLI Signed In" })).toBeVisible();

  await page.getByRole("button", { name: "Sign Out All CLI Logins" }).click();
  await expect(page.getByText("Sign out every computer signed in with meetcal login?")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(calls).toEqual([]);

  await page.getByRole("button", { name: "Sign Out All CLI Logins" }).click();
  await page.getByRole("button", { name: "Sign Out All", exact: true }).click();
  await expect(page.getByText("Signed out 2 CLI logins.")).toBeVisible();
  expect(calls).toEqual([{ args: {}, authorization: "Bearer token_user_ci" }]);
});

test("a failed sign-out of CLI logins is not sent again until Try Again", async ({ page }) => {
  await mockAuth(page);
  const calls = await mockRevokeAll(page, (call) => (call === 1 ? "fail" : 1));

  await page.goto("/link");
  await expect(page.getByRole("heading", { level: 1, name: "Enter Your Code" })).toBeVisible();
  await page.getByRole("button", { name: "Sign Out All CLI Logins" }).click();
  await page.getByRole("button", { name: "Sign Out All", exact: true }).click();
  await expect(page.locator(".link-revoke [role=alert]")).toContainText(/couldn't be reached|offline/);
  expect(calls).toHaveLength(1);

  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByText("Signed out 1 CLI login.")).toBeVisible();
  expect(calls).toHaveLength(2);
});

test("signed out, there is no sign-out of CLI logins to offer", async ({ page }) => {
  await mockAuth(page, { signedIn: false });
  await page.goto("/link?code=WXYZ-BCDF");
  await expect(page.getByRole("heading", { level: 1, name: "Sign In to Continue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign Out All CLI Logins" })).toHaveCount(0);
});

test("a connector requires explicit approval and shows its return address", async ({ page }) => {
  await mockAuth(page, { signedIn: true });
  const redirect = "https://example.com/callback";
  await routeQuery(page, "connectors:describe", () => ({ name: "Example", redirect, days: 90 }));
  const decisions: unknown[] = [];
  await routeMutation(page, "connectors:decide", (args) => {
    decisions.push(args);
    return null;
  });
  await page.goto("/link?connector=test");
  await expect(page.getByText(redirect)).toBeVisible();
  expect(decisions).toEqual([]);
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("status")).toContainText("Reconnect");
  expect(decisions).toEqual([{ request: "test", approve: false }]);
});

test("a saved connector decision whose app cannot be opened does not say the request expired", async ({ page }) => {
  await mockAuth(page, { signedIn: true });
  await routeQuery(page, "connectors:describe", () => ({ name: "Example", redirect: "https://example.com/callback", days: 90 }));
  await routeMutation(page, "connectors:decide", () => "https://");
  await page.goto("/link?connector=test");
  await page.getByRole("button", { name: "Allow Access" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Return to Your App" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Your choice was saved");
});

test("a failed connector lookup explains itself, and Try Again looks again", async ({ page }) => {
  await mockAuth(page, { signedIn: true });
  let lookups = 0;
  await routeQuery(page, "connectors:describe", (_args, route) => {
    lookups += 1;
    return lookups === 1
      ? route.abort("failed")
      : { name: "Example", redirect: "https://example.com/callback", days: 90 };
  });

  await page.goto("/link?connector=test");
  await expect(page.getByRole("alert")).toContainText(/couldn't be reached|offline/);
  await expect(page.getByRole("alert")).not.toContainText("connectors");

  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Connect to MeetCal?" })).toBeVisible();
  expect(lookups).toBe(2);
});

test("an expired connector request offers no retry", async ({ page }) => {
  await mockAuth(page, { signedIn: true });
  await routeQuery(page, "connectors:describe", () => null);
  await page.goto("/link?connector=test");
  await expect(page.getByRole("status")).toContainText("This request has expired. Reconnect from your app.");
  await expect(page.getByRole("button", { name: "Try Again" })).toHaveCount(0);
});

test("a failed connector decision keeps the request, and Try Again sends it again", async ({ page }) => {
  await mockAuth(page, { signedIn: true });
  await routeQuery(page, "connectors:describe", () => ({ name: "Example", redirect: "https://example.com/callback", days: 90 }));
  const decisions: unknown[] = [];
  await routeMutation(page, "connectors:decide", (args, route) => {
    decisions.push(args);
    return decisions.length === 1 ? route.abort("failed") : null;
  });

  await page.goto("/link?connector=test");
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("alert")).toContainText(/couldn't be reached|offline/);
  await page.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByRole("status")).toContainText("Reconnect");
  expect(decisions).toEqual([
    { request: "test", approve: false },
    { request: "test", approve: false },
  ]);
});
