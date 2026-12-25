import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const LANDMARK_RULES = [
  "landmark-main-is-top-level",
  "landmark-no-duplicate-main",
  "landmark-one-main",
  "landmark-banner-is-top-level",
  "landmark-contentinfo-is-top-level",
  "landmark-no-duplicate-banner",
  "landmark-no-duplicate-contentinfo",
];

export async function expectAccessible(page: Page, { include }: { include?: string } = {}) {
  const everything = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  const { violations } = await (include === undefined ? everything : everything.include(include)).analyze();
  const material = violations.filter(({ impact }) => impact === "serious" || impact === "critical");
  expect(material, `${page.url()} accessibility violations`).toEqual([]);
}

export async function expectLandmarks(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withRules(LANDMARK_RULES).analyze();
  expect(violations, `${page.url()} landmark violations`).toEqual([]);
}
