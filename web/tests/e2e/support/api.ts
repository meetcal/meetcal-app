import type { Page, Route } from "@playwright/test";
import { untilReceivedOrGivenUp, whileOnItsWay } from "./timing";
import { assertRecordedKeys, type Fields, isJsonText, wireAnswer } from "./wire";

export type AuthMockState = {
  signInMounts: Fields[];
  tokenUnreachable: boolean;
  notify: () => void;
  setUser: (id: string | null) => void;
};

declare global {
  interface Window {
    __authMock: AuthMockState;
  }
}

export type AuthMock = {
  signedIn?: boolean;
  serverEntitled?: boolean;
  refreshGrants?: boolean;
};

export type PassServer = {
  pass: string;
  entitled: boolean;
  refreshGrants: boolean;
  unavailable: boolean;
  rotatesInMs: number;
};

export async function mockAuth(
  page: Page,
  { signedIn = true, serverEntitled = true, refreshGrants = true }: AuthMock = {},
) {
  await page.addInitScript(({ signedIn }) => {
    type Listener = () => void;
    type ClerkUser = { id: string; primaryEmailAddress: { emailAddress: string } };
    const clerkUser = (id: string): ClerkUser => ({ id, primaryEmailAddress: { emailAddress: `${id}@example.com` } });
    const listeners: Listener[] = [];
    const mock: AuthMockState = {
      signInMounts: [],
      tokenUnreachable: false,
      notify: () => listeners.forEach((listener) => listener()),
      setUser: (id) => {
        clerk.isSignedIn = id !== null;
        clerk.user = id === null ? null : clerkUser(id);
        mock.notify();
      },
    };
    const clerk = {
      isSignedIn: signedIn,
      user: signedIn ? (clerkUser("user_ci") as ClerkUser | null) : null,
      load: async () => {},
      addListener: (listener: Listener) => {
        listeners.push(listener);
      },
      mountUserButton: (element: HTMLElement, options: unknown) => {
        element.textContent = "Test User";
        Object.assign(window, { __userButtonOptions: options });
      },
      unmountUserButton: () => {},
      mountSignIn: (element: HTMLElement, options: Record<string, unknown>) => {
        const title = document.createElement("h1");
        title.textContent = "Sign in to MeetCal";
        element.replaceChildren(title);
        mock.signInMounts.push(options);
      },
      unmountSignIn: () => {},
      openSignIn: () => {},
      get session() {
        const user = clerk.user;
        return clerk.isSignedIn && user ? { getToken: () => mock.tokenUnreachable ? Promise.reject(new Error("Failed to fetch")) : Promise.resolve(`token_${user.id}`) } : null;
      },
    };
    Object.assign(window, { __authMock: mock, __internal_ClerkUICtor: function ClerkUI() {}, Clerk: clerk });
  }, { signedIn });

  await page.route(CONVEX_API_URL, async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const body = route.request().postDataJSON() as { path?: string } | null;
    await route.fulfill(errorAnswer(`${body?.path ?? "a Convex function"} is not mocked in this test`).response);
  });

  for (const categories of ["reference:recordCategories", "reference:qualifyingTotalCategories"]) {
    await routeQuery(page, categories, () => []);
  }

  const server: PassServer = {
    pass: "pass_test",
    entitled: serverEntitled,
    refreshGrants,
    unavailable: false,
    rotatesInMs: 24 * 60 * 60 * 1000,
  };
  const passRequests: Array<string | undefined> = [];
  const accessCalls: Array<"pass" | "refresh"> = [];
  await routeQuery(page, "ageGroups:mine", () => ({ group: null }));
  await routeQuery(page, "accessPass:pass", (_args, route) => {
    const authorization = route.request().headers().authorization;
    passRequests.push(authorization);
    accessCalls.push("pass");
    if (!authorization) return errorAnswer("Server Error", { status: 401, error: "unauthorized" });
    if (server.unavailable) return errorAnswer("Server Error", { status: 503, error: "no access pass yet" });
    if (authorization !== "Bearer token_user_ci" || !server.entitled) {
      return errorAnswer("Server Error", { status: 403, error: "subscription required" });
    }
    return { pass: server.pass, rotatesAt: Date.now() + server.rotatesInMs };
  });

  await routeQuery(page, "results:athlete", () => wireAnswer("results:athlete", { name: "Rhys Fixture" }));

  const entitlementRefreshes: Array<string | undefined> = [];
  await routeAction(page, "entitlements:refresh", (_args, route) => {
    const authorization = route.request().headers().authorization;
    entitlementRefreshes.push(authorization);
    accessCalls.push("refresh");
    const active = server.refreshGrants && authorization === "Bearer token_user_ci";
    if (active) server.entitled = true;
    return { active };
  });
  return {
    server,
    passRequests,
    entitlementRefreshes,
    accessCalls,
    notify: () => page.evaluate(() => window.__authMock.notify()),
    setUser: (id: string | null) => page.evaluate((id) => window.__authMock.setUser(id), id),
    signInMounts: () => page.evaluate(() => window.__authMock.signInMounts),
    loseTokens: () =>
      page.evaluate(() => {
        window.__authMock.tokenUnreachable = true;
      }),
  };
}

export async function mockSubscribedUser(page: Page) {
  await mockAuth(page);
}

class UncomparedAnswer {
  constructor(readonly response: { status?: number; contentType: string; headers: Record<string, string>; body: string }) {}
}

function jsonResponse(body: unknown) {
  return {
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify(body),
  };
}

export function retryableResponse(status: 429 | 503, retryAfter?: string) {
  const response = jsonResponse({ error: status === 429 ? "rate limited" : "overloaded" });
  return new UncomparedAnswer({
    ...response,
    status,
    headers: {
      ...response.headers,
      "access-control-expose-headers": "retry-after",
      ...(retryAfter === undefined ? {} : { "retry-after": retryAfter }),
    },
  });
}

export function errorAnswer(message: string, errorData?: { status: number; error: string; code?: string }) {
  const body = { status: "error", errorMessage: message, ...(errorData ? { errorData } : {}), logLines: [] };
  return new UncomparedAnswer({ status: 560, ...jsonResponse(body) });
}

const successBody = (value: unknown) => jsonResponse({ status: "success", value, logLines: [] });

export const malformedAnswer = (value: unknown) => new UncomparedAnswer(successBody(value));

export const unreadableAnswer = () => new UncomparedAnswer({ ...jsonResponse(null), body: "{not json" });

const CONVEX_QUERY_URL = "https://disciplined-hare-790.convex.cloud/api/query";
const CONVEX_MUTATION_URL = "https://disciplined-hare-790.convex.cloud/api/mutation";
const CONVEX_ACTION_URL = "https://disciplined-hare-790.convex.cloud/api/action";
const CONVEX_API_URL = "https://disciplined-hare-790.convex.cloud/api/**";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
};

type Answer = (args: Fields, route: Route) => unknown;

export const routeQuery = (page: Page, fn: string, answer: Answer) => routeFunction(page, CONVEX_QUERY_URL, fn, answer);

export const routeMutation = (page: Page, fn: string, answer: Answer) =>
  routeFunction(page, CONVEX_MUTATION_URL, fn, answer);

export const routeAction = (page: Page, fn: string, answer: Answer) => routeFunction(page, CONVEX_ACTION_URL, fn, answer);

function responseOf(fn: string, value: unknown) {
  if (value instanceof UncomparedAnswer) return value.response;
  assertRecordedKeys(fn, value);
  return successBody(isJsonText(fn) ? { etag: '"test"', json: JSON.stringify(value) } : value);
}

async function routeFunction(page: Page, url: string, fn: string, answer: Answer) {
  isJsonText(fn);
  await page.route(url, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const body: { path?: string; args?: Fields } | null = request.postDataJSON();
    if (body?.path !== fn) {
      await route.fallback();
      return;
    }
    await whileOnItsWay(page, async () => {
      const value = await answer(body.args ?? {}, route);
      if (value === undefined || page.isClosed()) return;
      await route.fulfill(responseOf(fn, value));
      await untilReceivedOrGivenUp(request);
    });
  });
}

type NarrowedTable = "records" | "qualifyingTotals";

const NARROWED: Record<NarrowedTable, { categories: string; kind: string; argument: string }> = {
  records: { categories: "reference:recordCategories", kind: "record_type", argument: "federation" },
  qualifyingTotals: { categories: "reference:qualifyingTotalCategories", kind: "event_name", argument: "event" },
};

export async function routeNarrowedTable(page: Page, table: NarrowedTable, rows: Fields[]) {
  const { categories, kind, argument } = NARROWED[table];
  const distinct = new Map<string, Fields>();
  for (const row of rows) {
    const category = { [kind]: row[kind], gender: row.gender, age_category: row.age_category };
    distinct.set(JSON.stringify(category), category);
  }
  await routeQuery(page, categories, () => [...distinct.values()]);
  const asked: Fields[] = [];
  const same = (value: unknown, filter: unknown) =>
    filter === undefined || String(value).trim().toLowerCase() === String(filter).trim().toLowerCase();
  await routeQuery(page, `reference:${table}`, (args) => {
    asked.push(args);
    return rows.filter(
      (row) => same(row[kind], args[argument]) && same(row.gender, args.gender) && same(row.age_category, args.ageCategory),
    );
  });
  return asked;
}
