import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zlib } from "node:zlib";
import test from "node:test";
import { pathToRegexp } from "path-to-regexp";

const config = JSON.parse(
  await readFile(new URL("../../vercel.json", import.meta.url), "utf8"),
);

function headersFor(source) {
  const rule = config.headers.find((rule) => rule.source === source);
  return rule
    ? Object.fromEntries(rule.headers.map(({ key, value }) => [key.toLowerCase(), value]))
    : {};
}

const IMMUTABLE = "public, max-age=31536000, immutable";
const UNPADDED_TRUNK_HASH = "[0-9a-f]{1,16}";
const CONTENT_HASH = new RegExp(
  `[-_.](?:[0-9a-f]{16}(?:[./]|$)|${UNPADDED_TRUNK_HASH}(?:_bg\\.wasm|\\.css)$)`,
);

test("a file whose Trunk hash lost its leading zeros still counts as hashed, and an unhashed name does not", () => {
  for (const file of [
    "/meetcal-web-b1832a9a6a65a32d_bg.wasm",
    "/meetcal-web-schedule-builder-6a56e798790abbe_bg.wasm",
    "/meetcal-web-f3787e5aaf64f7_bg.wasm",
    "/styles-420bf70fb35274.css",
  ]) assert.match(file, CONTENT_HASH);
  for (const file of [
    "/meetcal-web_bg.wasm",
    "/meetcal-web-schedule-builder_bg.wasm",
    "/styles.css",
    "/meetcal-web-4d3747a3b140.js",
    "/favicon-16x16.png",
    "/404.html",
  ]) assert.doesNotMatch(file, CONTENT_HASH);
});

function cacheControlFor(path) {
  for (const { source, headers } of config.headers) {
    const header = headers.find(({ key }) => key.toLowerCase() === "cache-control");
    if (header && pathToRegexp(source).test(path)) return header.value;
  }
  return undefined;
}

async function filesUnder(directory, prefix = "") {
  const entries = await readdir(new URL(directory, import.meta.url), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await filesUnder(`${directory}${entry.name}/`, path)));
    else files.push(path);
  }
  return files;
}

test("every content-hashed file in the build is cached for a year, and nothing else is", async () => {
  const files = await filesUnder("../../dist/");
  const hashed = files.filter((path) => CONTENT_HASH.test(path));
  for (const required of [/^\/meetcal-web-[0-9a-f]{16}\.js$/, new RegExp(`^/meetcal-web-${UNPADDED_TRUNK_HASH}_bg\\.wasm$`), /^\/meetcal-web-schedule-builder-[0-9a-f]{16}\.js$/, new RegExp(`^/meetcal-web-schedule-builder-${UNPADDED_TRUNK_HASH}_bg\\.wasm$`), /^\/styles-.*\.css$/, /^\/snippets\/.*auth_bridge\.js$/, /^\/app-bootstrap-.*\.js$/]) {
    assert.ok(hashed.some((path) => required.test(path)), `no hashed file matches ${required}`);
  }
  for (const path of files) {
    if (hashed.includes(path)) {
      assert.equal(cacheControlFor(path), IMMUTABLE, `${path} is content-hashed and must be immutable`);
    } else {
      assert.notEqual(cacheControlFor(path), IMMUTABLE, `${path} keeps its name across deploys and must not be immutable`);
    }
  }
});

test("the glue and the snippet folder are named by their own content, so a year's cache never serves a stale one", async () => {
  const dist = new URL("../../dist/", import.meta.url);
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const [snippetFolder, ...others] = await readdir(new URL("snippets/", dist));
  assert.equal(others.length, 0);
  const snippetFiles = (await filesUnder("../../dist/snippets/" + snippetFolder + "/"))
    .map((path) => "." + path)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const snippetBytes = Buffer.concat(
    await Promise.all(snippetFiles.map((path) => readFile(new URL(`snippets/${snippetFolder}/${path.slice(2)}`, dist)))),
  );
  assert.ok(snippetFolder.endsWith(`-${hash(snippetBytes)}`), `${snippetFolder} is not named by its content`);
  const glue = (await readdir(dist)).filter((file) => /^meetcal-web-[0-9a-f]{16}\.js$/.test(file));
  assert.equal(glue.length, 1);
  const glueText = await readFile(new URL(glue[0], dist));
  assert.equal(glue[0], `meetcal-web-${hash(glueText)}.js`);
  const imported = [...glueText.toString().matchAll(/from ?["']\.\/(snippets\/[^"']+)["']/g)].map(([, path]) => path);
  assert.ok(imported.length > 0, "the glue imports no snippet");
  for (const path of imported) {
    assert.ok(path.startsWith(`snippets/${snippetFolder}/`), `the glue imports ${path} from another folder`);
    await readFile(new URL(path, dist));
  }
  const importObjectKeys = [...glueText.toString().matchAll(/"\.\/(snippets\/[^"]+)": ?\w/g)].map(([, path]) => path);
  for (const path of importObjectKeys) {
    assert.ok(!path.startsWith(`snippets/${snippetFolder}/`), `${path}: the Wasm imports its snippets under the name wasm-bindgen gave them`);
  }
});

test("pages and the routes they rewrite to revalidate on every visit", () => {
  for (const path of ["/", "/index.html", "/404.html", "/seo/records.html", "/records"]) {
    assert.equal(cacheControlFor(path), undefined, `${path} must keep Vercel's revalidating default`);
  }
});

const APPS = {
  site: "meetcal-web",
  scheduleBuilder: "meetcal-web-schedule-builder",
};

function appOfPage(file) {
  return file === "seo/schedule-builder.html" ? APPS.scheduleBuilder : APPS.site;
}

const ROUTES = (await readFile(new URL("../../shells/routes.txt", import.meta.url), "utf8"))
  .trim()
  .split("\n")
  .map((line) => {
    const [stem, path, title, description, robots, appLoads] = line.split("|");
    const file = stem === "index" ? "index.html" : stem === "404" ? "404.html" : `seo/${stem}.html`;
    return { stem, path, title, description, robots, appLoads, file };
  });

const builtPage = (file) => readFile(new URL(`../../dist/${file}`, import.meta.url), "utf8");
const headOf = (html) => html.slice(0, html.indexOf("</head>"));

test("a page that is an app starts its own app's downloads with the HTML", async () => {
  const pages = ROUTES.filter(({ appLoads }) => appLoads === "with-page");
  assert.ok(pages.length >= 15);
  for (const { file } of pages) {
    const app = appOfPage(file);
    const head = headOf(await builtPage(file));
    assert.match(head, new RegExp(`<link rel="modulepreload" href="/${app}-[0-9a-f]{16}\\.js"`), `${file}: no ${app} glue modulepreload`);
    for (const snippet of ["auth_bridge.js", "answer_store.js"]) {
      assert.match(head, new RegExp(`<link rel="modulepreload" href="/snippets/meetcal-web-[0-9a-f]+-[0-9a-f]{16}/src/${snippet.replace(".", "\\.")}"`), `${file}: no ${snippet} modulepreload`);
    }
    assert.match(head, new RegExp(`<link rel="preload" href="/${app}-${UNPADDED_TRUNK_HASH}_bg\\.wasm" as="fetch" type="application/wasm" crossorigin`), `${file}: no ${app} wasm preload`);
    const otherApp = app === APPS.site ? APPS.scheduleBuilder : APPS.site;
    assert.doesNotMatch(head, new RegExp(`href="/${otherApp}-[0-9a-f]`), `${file}: preloads the ${otherApp} app`);
  }
});

test("a marketing page paints before it asks for the app", async () => {
  const pages = ROUTES.filter(({ appLoads }) => appLoads === "after-paint");
  assert.deepEqual(pages.map(({ path }) => path), ["/", "/features", "/pricing", "/weightlifting-rankings", "/weightlifting-records", "/weightlifting-meets", "/privacy", "/terms"]);
  for (const { file } of pages) {
    const html = await builtPage(file);
    assert.doesNotMatch(headOf(html), /rel="(?:module)?preload"|\.wasm/, `${file} downloads the app with the page`);
    const bootstrap = html.match(/<script type="module" src="\/(app-bootstrap-[0-9a-f]{16}\.js)"><\/script>/)?.[1];
    assert.match(await builtPage(bootstrap), /else afterFirstPaint\(startApp\);/);
  }
});

test("no classic script in a page's head blocks its first paint", async () => {
  for (const { file } of ROUTES) assert.doesNotMatch(headOf(await builtPage(file)), /<script src=/, file);
});

test("every page shell paints its route's own page before the app runs", async () => {
  assert.ok(ROUTES.length >= 20);
  for (const { stem, file } of ROUTES) {
    const html = await builtPage(file);
    const shell = await readFile(new URL(`../../shells/${stem}.html`, import.meta.url), "utf8");
    const dated = shell.trimEnd().replaceAll("{{build-year}}", String(new Date().getUTCFullYear()));
    assert.ok(html.includes(`<div id="app-prerendered" class="app-prerendered">${dated}</div>`), `${file} lacks its route's shell`);
    assert.doesNotMatch(html, /\{\{/, `${file} has an unfilled placeholder`);
  }
});

test("every page with a canonical URL carries its structured data, and no other page does", async () => {
  for (const { stem, path, file } of ROUTES) {
    const blocks = [...(await builtPage(file)).matchAll(/<script id="structured-data" type="application\/ld\+json">(.*?)<\/script>/gs)];
    assert.equal(blocks.length, path === "" ? 0 : 1, file);
    for (const [, data] of blocks) {
      const parsed = JSON.parse(data);
      assert.deepEqual(parsed, JSON.parse(await readFile(new URL(`../../shells/${stem}.jsonld`, import.meta.url), "utf8")));
      assert.equal(parsed["@context"], "https://schema.org");
    }
  }
});

test("every page shares the app's picture at the size its tags give", async () => {
  const picture = await readFile(new URL("../../dist/images/social-card.png", import.meta.url));
  const [width, height] = [picture.readUInt32BE(16), picture.readUInt32BE(20)];
  assert.deepEqual([width, height], [1200, 630]);
  for (const { file } of ROUTES) {
    const head = headOf(await builtPage(file));
    const content = (key) => head.match(new RegExp(`(?:name|property)="${key}" content="([^"]*)"`))?.[1];
    assert.equal(content("og:image"), "https://www.meetcal.app/images/social-card.png", file);
    assert.equal(content("twitter:image"), content("og:image"), file);
    assert.equal(content("og:image:width"), String(width), file);
    assert.equal(content("og:image:height"), String(height), file);
    assert.equal(content("twitter:card"), "summary_large_image", file);
    assert.ok((content("og:image:alt") ?? "").length > 40, file);
  }
});

test("the stylesheets are minified, and only the Schedule Builder downloads its own", async () => {
  const dist = new URL("../../dist/", import.meta.url);
  const sheets = (await readdir(dist)).filter((file) => file.endsWith(".css"));
  assert.equal(sheets.length, 2);
  for (const sheet of sheets) {
    const css = await readFile(new URL(sheet, dist), "utf8");
    assert.ok(css.split("\n").length < 5, `${sheet} is not minified`);
  }
  for (const { file } of ROUTES) {
    const linked = [...headOf(await builtPage(file)).matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map(([, name]) => name);
    assert.equal(linked.length, file === "seo/schedule-builder.html" ? 2 : 1, file);
    assert.equal(linked.some((name) => name.startsWith("styles-schedule-builder-")), file === "seo/schedule-builder.html", file);
  }
});

const budgets = JSON.parse(await readFile(new URL("../budgets.json", import.meta.url), "utf8"));
const WASM_RAW_BUDGET_BYTES = budgets.wasmRawBytes;
const WASM_BROTLI_11_BUDGET_BYTES = budgets.wasmBrotli11Bytes;
const SCHEDULE_BUILDER_WASM_RAW_BUDGET_BYTES = budgets.scheduleBuilderWasmRawBytes;
const SCHEDULE_BUILDER_WASM_BROTLI_11_BUDGET_BYTES = budgets.scheduleBuilderWasmBrotli11Bytes;
const REQUESTS_BEFORE_WASM_BUDGET = budgets.requestsBeforeWasm;

async function builtWasm(app) {
  const dist = new URL("../../dist/", import.meta.url);
  const names = (await readdir(dist)).filter((file) => new RegExp(`^${app}-${UNPADDED_TRUNK_HASH}_bg\\.wasm$`).test(file));
  assert.equal(names.length, 1, `expected one content-hashed ${app} Wasm binary in dist/`);
  return readFile(new URL(names[0], dist));
}

function brotli11(bytes) {
  return brotliCompressSync(bytes, {
    params: {
      [zlib.BROTLI_PARAM_QUALITY]: 11,
      [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  });
}

function assertWasmWithin(name, wasm, rawBudget, brotliBudget) {
  assert.ok(wasm.length <= rawBudget, `${name} is ${wasm.length} bytes, over its ${rawBudget}-byte budget`);
  const brotli = brotli11(wasm);
  assert.ok(brotli.length <= brotliBudget, `${name} is ${brotli.length} bytes at brotli 11, over its ${brotliBudget}-byte budget`);
}

async function builtPages() {
  const seo = (await readdir(new URL("../../dist/seo/", import.meta.url))).map((file) => `seo/${file}`);
  return ["index.html", "404.html", ...seo.filter((file) => file.endsWith(".html"))];
}

test("the Wasm binary stays inside its raw and brotli-11 size budgets", async () => {
  assertWasmWithin("the Wasm binary", await builtWasm(APPS.site), WASM_RAW_BUDGET_BYTES, WASM_BROTLI_11_BUDGET_BYTES);
});

test("the Schedule Builder's own Wasm binary stays inside its raw and brotli-11 size budgets", async () => {
  assertWasmWithin(
    "the Schedule Builder's Wasm binary",
    await builtWasm(APPS.scheduleBuilder),
    SCHEDULE_BUILDER_WASM_RAW_BUDGET_BYTES,
    SCHEDULE_BUILDER_WASM_BROTLI_11_BUDGET_BYTES,
  );
});

test("no page asks for more than its budget of files before the Wasm binary", async () => {
  const fetching = /<link\b[^>]*\brel="(?:stylesheet|preload|modulepreload)"[^>]*>|<script\b[^>]*\bsrc=/g;
  for (const file of await builtPages()) {
    const html = await readFile(new URL(`../../dist/${file}`, import.meta.url), "utf8");
    const wasmPreload = html.search(new RegExp(`<link rel="preload" href="/${appOfPage(file)}-[0-9a-f]+_bg\\.wasm"`));
    const before = html.slice(0, wasmPreload === -1 ? undefined : wasmPreload).match(fetching) ?? [];
    const requests = 1 + before.length;
    assert.ok(
      requests <= REQUESTS_BEFORE_WASM_BUDGET,
      `${file}: ${requests} requests (the page and ${before.join(", ")}) start before the Wasm binary; the budget is ${REQUESTS_BEFORE_WASM_BUDGET}`,
    );
  }
});

test("the release build optimizes the Wasm binary for size", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  assert.match(html, /<link data-trunk rel="rust" data-wasm-opt="z"[^>]*\/>/);
  assert.match(html, /<link data-trunk rel="rust"[^>]* data-bin="meetcal-web" \/>/);

  const cargo = await readFile(new URL("../../Cargo.toml", import.meta.url), "utf8");
  const release = cargo.slice(cargo.indexOf("[profile.release]"));
  for (const setting of ['opt-level = "z"', "lto = true", "codegen-units = 1", "strip = true"]) {
    assert.ok(release.includes(setting), `[profile.release] is missing ${setting}`);
  }
});

test("every page shows a loading shell until the app mounts", async () => {
  for (const file of ["index.html", "seo/features.html", "seo/results.html", "404.html"]) {
    const html = await readFile(new URL(`../../dist/${file}`, import.meta.url), "utf8");
    assert.match(html, /<div id="app-loading"[^>]*role="status"/, `${file} has no loading shell`);
    assert.match(html, /<noscript>/, `${file} has no <noscript> message`);
    assert.match(html, /<p class="app-loading-slow">[^<]*<a href="">/, `${file} has no slow-load reload link`);
  }
});

test("the Schedule Builder's Trunk page is the site's, with the builder's binary and styles", async () => {
  const site = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const builder = await readFile(new URL("../../schedule-builder.html", import.meta.url), "utf8");
  const siteStyles = '    <link data-trunk rel="css" href="styles.css" />\n';
  assert.ok(site.includes(siteStyles));
  assert.equal(
    builder,
    site
      .replace('data-bin="meetcal-web"', 'data-bin="meetcal-web-schedule-builder"')
      .replace(siteStyles, `${siteStyles}    <link data-trunk rel="css" href="styles-schedule-builder.css" />\n`),
  );
});

test("each app's bootstrap loads its own Wasm and reports a failed load instead of leaving the page blank", async () => {
  const dist = new URL("../../dist/", import.meta.url);
  const names = (await readdir(dist)).filter((file) => /^app-bootstrap-[0-9a-f]{16}\.js$/.test(file));
  assert.equal(names.length, 2, "expected one content-hashed bootstrap per app in dist/");
  for (const [page, app] of [["index.html", APPS.site], ["seo/schedule-builder.html", APPS.scheduleBuilder]]) {
    const html = await readFile(new URL(page, dist), "utf8");
    const name = names.find((candidate) => html.includes(`<script type="module" src="/${candidate}"></script>`));
    assert.ok(name, `${page} loads no content-hashed bootstrap`);
    const bootstrap = await readFile(new URL(name, dist), "utf8");
    assert.doesNotMatch(bootstrap, /^import /m);
    assert.match(bootstrap, new RegExp(`await import\\("/${app}-[0-9a-f]{16}\\.js"\\)`));
    assert.match(bootstrap, new RegExp(`fetch\\("/${app}-${UNPADDED_TRUNK_HASH}_bg\\.wasm"\\)`));
    assert.match(bootstrap, /catch \(error\)/);
    assert.match(bootstrap, /couldn\\u2019t load/);
    assert.match(bootstrap, /location\.reload\(\)/);
  }
});
