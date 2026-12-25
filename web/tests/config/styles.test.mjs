import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const web = new URL("../../", import.meta.url);
const css = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
const source = new URL("../../src/", import.meta.url);
const views = await Promise.all(
  (await readdir(source, { recursive: true }))
    .filter((path) => path.endsWith(".rs"))
    .map(async (path) => [path, await readFile(new URL(path, source), "utf8")]),
);

const stylesheet = css.replace(/\/\*[\s\S]*?\*\//g, "");
const markup = [
  ...views.map(([, rust]) => rust),
  ...(await Promise.all(
    [
      ...(await readdir(web)).filter((name) => name.endsWith(".html")),
      ...(await readdir(new URL("scripts/", web))).map((name) => `scripts/${name}`),
    ].map((path) => readFile(new URL(path, web), "utf8")),
  )),
].join("\n");

function unusedClasses(stylesheet, markup) {
  const words = new Set(markup.match(/[\w-]+/g));
  const selectors = [...stylesheet.matchAll(/([^{};]+)\{/g)].map(([, prelude]) => prelude.trim()).filter((prelude) => !prelude.startsWith("@"));
  const classes = new Set(selectors.flatMap((selector) => [...selector.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name)));
  return [...classes].filter((name) => !name.startsWith("cl-") && !words.has(name));
}

const BLACK_OR_WHITE = /#(?:fff|000|ffffff|000000)\b|rgba?\(\s*(?:255,\s*255,\s*255|0,\s*0,\s*0)\b[^)]*\)/gi;

function unnamedColors(stylesheet) {
  const [screen] = stylesheet.split("@media print");
  return [...screen.matchAll(/([\w-]+)\s*:([^;{}]+)[;}]/g)]
    .filter(([, property, value]) => !property.startsWith("--") && /#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\(/i.test(value.replace(BLACK_OR_WHITE, "")))
    .map(([declaration]) => declaration.replace(/\s+/g, " "));
}

test("every class styles.css styles is one a page writes", () => {
  assert.deepEqual(unusedClasses(stylesheet, markup), []);
  assert.deepEqual(unusedClasses(".used, .left-over:hover { color: red; }", 'class="used"'), ["left-over"]);
});

test("a color outside a custom property is white, black or a token", () => {
  assert.deepEqual(unnamedColors(stylesheet), []);
  assert.deepEqual(unnamedColors("a { --danger: #c53b35; color: #fff; background: rgba(0, 0, 0, 0.5); }"), []);
  assert.deepEqual(unnamedColors("a { color: #c53b35; }"), ["color: #c53b35;"]);
  assert.deepEqual(unnamedColors("a { border: 1px solid rgba(1, 2, 3, 0.5) }"), ["border: 1px solid rgba(1, 2, 3, 0.5) }"]);
});

test("the print styles are the last block of styles.css", () => {
  const [, print] = stylesheet.split("@media print");
  assert.doesNotMatch(print, /\n\}\s*\S/);
});

test("every custom property styles.css reads is declared", () => {
  const declared = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name));
  const undeclared = [...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)]
    .map(([, name]) => name)
    .filter((name) => !declared.has(name));
  assert.deepEqual([...new Set(undeclared)], []);
});

test("a status line is a DataStatus, which gives it its role", () => {
  const writtenOut = views.filter(([, rust]) => rust.includes('class="data-status')).map(([path]) => path);
  assert.ok(views.length > 40, `read only ${views.length} files`);
  assert.deepEqual(
    writtenOut.filter((path) => !["shared/ui.rs", "shared/loading.rs"].includes(path)),
    [],
  );
});
