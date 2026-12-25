import { expect, type Page } from "@playwright/test";

export async function openApp(page: Page, path: string) {
  await page.goto(path);
  await expectLiveApp(page);
}

export async function expectLiveApp(page: Page) {
  await expect(page.locator("#app-prerendered")).toHaveCount(0);
}
