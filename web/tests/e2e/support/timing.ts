import { expect, type Page, type Request } from "@playwright/test";

const answersOnTheirWay = new WeakMap<Page, number>();

export function heldAnswer() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

export async function whileOnItsWay(page: Page, answer: () => Promise<void>) {
  const change = (by: number) => answersOnTheirWay.set(page, (answersOnTheirWay.get(page) ?? 0) + by);
  change(1);
  try {
    await answer();
  } finally {
    change(-1);
  }
}

export async function untilReceivedOrGivenUp(request: Request) {
  await request
    .response()
    .then((response) => response?.finished())
    .catch(() => undefined);
}

export async function expectStays(page: Page, assertion: () => Promise<void> | void) {
  await expect.poll(() => answersOnTheirWay.get(page) ?? 0, { message: "every mocked answer is delivered" }).toBe(0);
  await page.evaluate(
    () => new Promise<void>((painted) => requestAnimationFrame(() => requestAnimationFrame(() => painted()))),
  );
  await assertion();
}

export const measureFor = (page: Page, ms: number) => page.waitForTimeout(ms);
