import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { pathToRegexp } from "path-to-regexp";

const config = JSON.parse(
  await readFile(new URL("../../vercel.json", import.meta.url), "utf8"),
);
const globalHeaders = Object.fromEntries(
  config.headers
    .find(({ source }) => source === "/(.*)")
    .headers.map(({ key, value }) => [key.toLowerCase(), value]),
);

test("Vercel deploys only when asked, never on a push or a pull request", () => {
  assert.deepEqual(config.git, { deploymentEnabled: false });
});

test("production responses enforce HTTPS and a restrictive CSP", () => {
  assert.match(globalHeaders["strict-transport-security"], /max-age=31536000/);

  const csp = globalHeaders["content-security-policy"];
  for (const directive of [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "worker-src 'self' blob:",
    "upgrade-insecure-requests",
  ]) {
    assert.ok(csp.includes(directive), `missing CSP directive: ${directive}`);
  }
  assert.ok(!csp.includes("'unsafe-eval'"), "CSP must not allow general JavaScript eval");
  const capture = "https://us.i.posthog.com/i/v0/e/";
  assert.ok(csp.split("; ").find((rule) => rule.startsWith("connect-src ")).split(" ").includes(capture));
  assert.doesNotMatch(csp.replace(capture, ""), /posthog\.com/i, "no PostHog scripts or other endpoints");
});

test("CSP preserves the application's existing provider integrations", () => {
  const csp = globalHeaders["content-security-policy"];
  for (const source of [
    "'wasm-unsafe-eval'",
    "https://*.clerk.accounts.dev",
  ]) {
    assert.ok(csp.includes(source), `missing required CSP source: ${source}`);
  }

  const connectSrc = csp
    .split(";")
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith("connect-src "));
  for (const source of [
    "https://clerk.meetcal.app",
    "https://disciplined-hare-790.convex.cloud",
  ]) {
    assert.ok(
      connectSrc.includes(source),
      `connect-src must allow the production API host: ${source}`,
    );
  }
});

test("the Atlas page lives on atlas.meetcal.app, behind a permanent redirect", () => {
  assert.deepEqual(
    config.redirects.find(({ source }) => source === "/atlas"),
    { source: "/atlas", destination: "https://atlas.meetcal.app/", permanent: true },
  );
});

test("production rewrites serve route-specific metadata shells", async () => {
  const featureRewrite = config.rewrites.find(({ source }) => source === "/features");
  assert.equal(featureRewrite.destination, "/seo/features.html");

  for (const route of ["meet-center", "club-dashboard", "wso-dashboard", "link", "submit-meet"]) {
    const rewrite = config.rewrites.find(({ source }) => source === `/${route}`);
    assert.equal(rewrite.destination, `/seo/${route}.html`);
  }

  assert.equal(config.rewrites.find(({ source }) => source === "/wrapped").destination, "/seo/wrapped.html");
  const wrappedHtml = await readFile(new URL("../../dist/seo/wrapped.html", import.meta.url), "utf8");
  assert.match(wrappedHtml, /name="description"\s+content="Free Weightlifting Wrapped: /);
  assert.doesNotMatch(wrappedHtml, /name="description"[^>]*subscription/);
  for (const line of (await readFile(new URL("../../shells/routes.txt", import.meta.url), "utf8")).trim().split("\n")) {
    const [stem, path] = line.split("|");
    if (path === "" || path === "/") continue;
    assert.equal(config.rewrites.find(({ source }) => source === path)?.destination, `/seo/${stem}.html`, path);
  }

  assert.equal(config.rewrites.find(({ source }) => source === "/schedule-builder").destination, "/seo/schedule-builder.html");
});

test("script-src allows only the pinned SDK versions, which load with SRI", async () => {
  const bridge = await readFile(new URL("../../src/auth_bridge.js", import.meta.url), "utf8");
  const constant = (name) => bridge.match(new RegExp(`const ${name} = "([^"]+)";`))?.[1];
  const scriptSrc = globalHeaders["content-security-policy"]
    .split(";")
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith("script-src "))
    .split(" ")
    .slice(1);

  const pinned = [
    ["CLERK_UI", "https://cdn.jsdelivr.net/npm/@clerk/ui@"],
    ["CLERK_JS", "https://cdn.jsdelivr.net/npm/@clerk/clerk-js@"],
  ];
  for (const [name, prefix] of pinned) {
    const version = constant(`${name}_VERSION`);
    assert.match(version ?? "", /^\d+\.\d+\.\d+$/, `${name}_VERSION`);
    assert.ok(scriptSrc.includes(`${prefix}${version}/`), `script-src must allow ${prefix}${version}/`);
    assert.match(constant(`${name}_INTEGRITY`) ?? "", /^sha384-[A-Za-z0-9+/]{64}$/, `${name}_INTEGRITY`);
  }
  assert.equal((bridge.match(/integrity: [A-Z_]+_INTEGRITY/g) ?? []).length, pinned.length);

  for (const host of ["https://cdn.jsdelivr.net", "https://unpkg.com"]) {
    assert.ok(!scriptSrc.includes(host) && !scriptSrc.includes(`${host}/`), `script-src allows all of ${host}`);
  }
  for (const source of scriptSrc.filter((source) => /jsdelivr|unpkg/.test(source))) {
    assert.ok(pinned.some(([name, prefix]) => source === `${prefix}${constant(`${name}_VERSION`)}/`), source);
  }
});

test("every route source is a pattern Vercel accepts", () => {
  const rules = [...(config.headers ?? []), ...(config.redirects ?? []), ...(config.rewrites ?? [])];
  assert.ok(rules.length > 0, "vercel.json has no route rules");
  for (const { source } of rules) {
    assert.doesNotThrow(() => pathToRegexp(source), `${source} is not a valid route source pattern`);
  }
});
