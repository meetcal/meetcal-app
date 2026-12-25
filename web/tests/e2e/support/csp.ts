import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

declare global {
  interface Window {
    __cspViolations: string[];
  }
}

const vercelConfig: { headers: Array<{ headers: Array<{ key: string; value: string }> }> } = JSON.parse(
  readFileSync(join(process.cwd(), "vercel.json"), "utf8"),
);

function productionPolicy() {
  const header = vercelConfig.headers
    .flatMap(({ headers }) => headers)
    .find(({ key }) => key === "Content-Security-Policy");
  if (!header) throw new Error("vercel.json sets no Content-Security-Policy");
  return header.value.replace("; upgrade-insecure-requests", "");
}

export async function enforceProductionCsp(page: Page) {
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations.push(`${event.violatedDirective}: ${event.blockedURI}`);
    });
  });
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": productionPolicy() },
    });
  });
  return { violations: () => page.evaluate(() => window.__cspViolations) };
}
