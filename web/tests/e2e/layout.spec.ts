import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { errorAnswer, mockSubscribedUser, routeQuery } from "./support/api";
import { publicRoutes } from "./support/routes";
import { openApp } from "./support/app";

const tabToLink = (browserName: string) => (browserName === "webkit" ? "Alt+Tab" : "Tab");

test("desktop navigation remains visible and complete", async ({ page, isMobile }) => {
  test.skip(isMobile, "Desktop-only navigation assertion");
  await openApp(page, "/");
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  await expect(page.locator("details.mobile-nav")).toBeHidden();
  await expect(page.getByRole("link", { name: "Competition Data" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Products" }).click();
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "War Games" })).toHaveAttribute("href", "https://wargames.meetcal.app");
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Atlas" })).toHaveAttribute("href", "https://atlas.meetcal.app/?utm_source=meetcal&utm_medium=web_header");
});

test("the Products menu says whether it is open and works by keyboard, mouse and touch", async ({ page, isMobile, browserName }) => {
  test.skip(isMobile, "Desktop-only navigation assertion");
  await openApp(page, "/");
  const products = page.getByRole("button", { name: "Products" });
  const wargames = page.locator("#products-menu").getByRole("link", { name: "War Games" });
  await expect(products).toHaveAttribute("aria-expanded", "false");
  await expect(wargames).toBeHidden();

  await products.focus();
  await expect(products).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(products).toHaveAttribute("aria-expanded", "true");
  await expect(wargames).toBeVisible();
  await page.keyboard.press(tabToLink(browserName));
  await expect(page.locator("#products-menu a:focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(products).toHaveAttribute("aria-expanded", "false");
  await expect(products).toBeFocused();
  await expect(wargames).toBeHidden();

  const brand = page.getByRole("banner").getByRole("link", { name: "MeetCal", exact: true });
  await brand.focus();
  await products.hover();
  await page.keyboard.press("Escape");
  await expect(products).toHaveAttribute("aria-expanded", "false");
  await expect(brand).toBeFocused();
  await page.mouse.move(0, 400);

  await products.hover();
  await expect(products).toHaveAttribute("aria-expanded", "true");
  await wargames.hover();
  await expect(wargames).toBeVisible();
  await page.mouse.move(0, 400);
  await expect(products).toHaveAttribute("aria-expanded", "false");
  await expect(wargames).toBeHidden();

  const touch = (type: string) => products.dispatchEvent(type, { pointerType: "touch", bubbles: true });
  await touch("pointerdown");
  await products.dispatchEvent("click");
  await expect(products).toHaveAttribute("aria-expanded", "true");
  await page.locator("#main-content").dispatchEvent("pointerdown", { pointerType: "touch", bubbles: true });
  await expect(products).toHaveAttribute("aria-expanded", "false");
});

test("the skip link is the first stop and moves focus to the page's content", async ({ page, browserName }) => {
  for (const path of ["/", "/subscription", "/schedule-builder", "/records"]) {
    await openApp(page, path);
    const skip = page.getByRole("link", { name: "Skip to Main Content" });
    expect((await skip.boundingBox())?.height, `${path} hidden until focused`).toBeLessThanOrEqual(1);
    await page.keyboard.press(tabToLink(browserName));
    await expect(skip, `${path} first stop`).toBeFocused();
    await expect(skip).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content"), `${path} focus`).toBeFocused();
  }
});

test("the skip link leaves a sign-in step in the address alone", async ({ page }) => {
  await openApp(page, "/records#/factor-one");
  await page.getByRole("link", { name: "Skip to Main Content" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  expect(new URL(page.url()).hash).toBe("#/factor-one");
});

test("a secondary access button keeps its light fill on hover", async ({ page, isMobile }) => {
  test.skip(isMobile, "Hover needs a mouse");
  await openApp(page, "/subscription");
  const button = page.getByRole("link", { name: "Open on Android" });
  await button.hover();
  await expect(button).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, -1)");
  const fill = await button.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.background = "color-mix(in srgb, var(--accent) 8%, var(--card))";
    document.body.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return expected;
  });
  await expect(button).toHaveCSS("background-color", fill);
});

test("the skip link comes before the analytics question on a first visit", async ({ page, browserName }) => {
  await page.addInitScript(() => localStorage.removeItem("meetcal:website-analytics:v1"));
  await openApp(page, "/");
  await expect(page.getByRole("complementary", { name: "Allow Website Analytics?" })).toBeVisible();
  await page.keyboard.press(tabToLink(browserName));
  await expect(page.getByRole("link", { name: "Skip to Main Content" })).toBeFocused();
});

test("a visitor who skipped to the content before the app started stays there", async ({ page }) => {
  const served = await readFile("dist/seo/features.html", "utf8");
  await page.route((url) => url.pathname === "/features", (route) => route.fulfill({ contentType: "text/html", body: served }));
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/_bg\.wasm$/, async (route) => {
    await released;
    await route.continue();
  });
  const appRequested = page.waitForRequest(/_bg\.wasm$/);
  await page.goto("/features", { waitUntil: "commit" });
  await appRequested;
  await page.getByRole("link", { name: "Skip to Main Content" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  release();
  await expect(page.locator("#app-prerendered")).toHaveCount(0);
  await expect(page.locator("#main-content")).toBeFocused();
});

test("the prices and the guides print whole, and a tool prints without its instructions", async ({ page }) => {
  await page.emulateMedia({ media: "print" });
  for (const [path, printed] of [["/pricing", true], ["/weightlifting-records", true], ["/wrapped", false], ["/schedule-builder", false]] as const) {
    await openApp(page, path);
    await expect(page.locator(".guide-section").first(), path).toBeVisible({ visible: printed });
  }
});

test("both download buttons can be clicked on a first visit, beside the analytics question", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.removeItem("meetcal:website-analytics:v1"));
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await openApp(page, "/");
  const banner = page.getByRole("complementary", { name: "Allow Website Analytics?" });
  await expect(banner).toBeVisible();
  for (const name of ["Download for iOS", "Download for Android"]) {
    const button = page.locator("main").getByRole("group", { name: "Download the MeetCal mobile app" }).getByRole("link", { name });
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click({ trial: true });
  }
  const answers = await Promise.all(["Accept", "Decline"].map((name) => banner.getByRole("button", { name, exact: true }).boundingBox()));
  expect(answers[0]?.width).toBeCloseTo(answers[1]?.width ?? 0, 0);
  expect(answers[0]?.height).toBeCloseTo(answers[1]?.height ?? 0, 0);
});

test("the home page's card links are tall enough to tap", async ({ page }) => {
  await openApp(page, "/");
  for (const name of ["Get It for iPhone or iPad", "Get It for Android", "Explore Competition Data"]) {
    const box = await page.locator(".interaction-card").getByRole("link", { name }).boundingBox();
    expect(box?.height, name).toBeGreaterThanOrEqual(24);
  }
});

test("the competition data menu closes after one of its pages is opened", async ({ page, isMobile }) => {
  test.skip(isMobile, "Desktop-only navigation assertion");
  await openApp(page, "/");
  const navigation = page.getByRole("navigation", { name: "Primary navigation" });
  const wrapped = navigation.locator('.nav-menu-panel a[href="/wrapped"]');
  await navigation.getByRole("link", { name: "Competition Data" }).hover();
  await expect(navigation.getByText(/sign-in and a subscription/)).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Plans and Prices" })).toHaveAttribute("href", "/pricing");
  await expect(wrapped).toBeVisible();
  await wrapped.click();
  await expect(page).toHaveURL(/\/wrapped$/);
  await expect(wrapped).toBeHidden();
  await expect(navigation.getByRole("link", { name: "Privacy" })).toHaveCount(0);
  await expect(navigation.getByRole("link", { name: "Terms" })).toHaveCount(0);
  await page.mouse.move(0, 400);
  await navigation.getByRole("link", { name: "Competition Data" }).hover();
  await expect(wrapped).toBeVisible();
  await wrapped.click();
  await expect(wrapped).toBeHidden();
});

test("mobile navigation opens and supports internal navigation", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only navigation assertion");
  await openApp(page, "/");
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeHidden();
  const menu = page.locator("details.mobile-nav");
  await menu.locator("summary").click();
  await expect(menu.getByText(/sign-in and a subscription/)).toBeVisible();
  await expect(menu.getByRole("link", { name: "Plans and Prices" })).toHaveAttribute("href", "/pricing");
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "War Games" })).toHaveAttribute("href", "https://wargames.meetcal.app");
  await expect(page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Atlas" })).toHaveAttribute("href", "https://atlas.meetcal.app/?utm_source=meetcal&utm_medium=web_header");
  await expect(page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Privacy" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Terms" })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Features" }).click();
  await expect(page).toHaveURL(/\/features$/);
  await expect(page.getByRole("heading", { level: 1, name: "Everything You Need Before the Bar Is Loaded" })).toBeVisible();
  await expect(page.locator("details.mobile-nav")).not.toHaveAttribute("open", "");
});

test("mobile pages and key containers stay within the viewport", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only layout assertion");
  for (const [path] of publicRoutes) {
    await page.goto(path);
    const layout = await page.evaluate(() => {
      const viewport = document.documentElement.clientWidth;
      const selectors = [".site-header", ".hero-section", ".features-page", ".access-card", "main main", ".site-footer"];
      const boxes = selectors.flatMap((selector) =>
        [...document.querySelectorAll<HTMLElement>(selector)]
          .filter((element) => element.offsetParent !== null)
          .map((element) => ({ selector, ...element.getBoundingClientRect().toJSON() })),
      );
      return { viewport, scrollWidth: document.documentElement.scrollWidth, offenders: boxes.filter(({ left, right }) => left < -1 || right > viewport + 1) };
    });
    expect(layout.scrollWidth, `${path} page width`).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.offenders, `${path} overflowing containers`).toEqual([]);
  }
});

test("mobile subscription actions are full-width touch targets", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only layout assertion");
  await page.goto("/subscription");
  const links = page.locator(".mobile-subscription-links .access-button");
  await expect(links).toHaveCount(2);
  const container = await page.locator(".mobile-subscription-links").boundingBox();
  for (const link of await links.all()) {
    const box = await link.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual((container?.width ?? 0) - 1);
  }
});

test("authenticated mobile headers fit at narrow widths", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only authenticated layout assertion");
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:qualifyingTotals", () => []);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/qualifying-totals");
  await expect(page.getByRole("heading", { name: "Qualifying Totals" })).toBeVisible();
  await expect(page.locator(".clerk-user-button")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
});

test("mobile layouts tolerate landscape and enlarged text", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only responsive layout assertion");
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto("/features");
  await page.addStyleTag({ content: "html { font-size: 125%; }" });
  const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("competition loading and error states stay contained", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Mobile-only data-state layout assertion");
  await mockSubscribedUser(page);
  await routeQuery(page, "reference:qualifyingTotals", async () => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return errorAnswer("unavailable");
  });
  await openApp(page, "/qualifying-totals");
  await expect(page.locator(".data-table-skeleton")).toBeVisible();
  await expect(page.getByText(/could not load qualifying totals/i)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => document.documentElement.clientWidth + 1));
});
