import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const web = new URL("../../", import.meta.url);
const SHEETS = ["styles.css", "styles-schedule-builder.css"];
const sheets = await Promise.all(SHEETS.map((name) => readFile(new URL(name, web), "utf8")));
const css = sheets.join("\n");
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
  const screen = stylesheet.replace(/@media print \{[\s\S]*?\n\}/g, "");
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

test("the print styles are the last block of each stylesheet", () => {
  for (const [index, sheet] of sheets.entries()) {
    const [, print] = sheet.split("@media print");
    assert.ok(print, `${SHEETS[index]} has no print styles`);
    assert.doesNotMatch(print, /\n\}\s*\S/, SHEETS[index]);
  }
});

test("the Schedule Builder's classes are styled in its own stylesheet, which no other page downloads", () => {
  const [site, builder] = sheets.map((sheet) => [...sheet.matchAll(/^\s*\.([a-z][\w-]*)/gm)].map(([, name]) => name));
  assert.deepEqual(site.filter((name) => name.startsWith("builder-") && name !== "builder-toolbar-status"), []);
  assert.deepEqual(builder.filter((name) => !name.startsWith("builder-")), []);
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

function tokensOf(block) {
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

const [, lightBlock, darkBlock] = css.match(/^:root \{([\s\S]*?)\n\}[\s\S]*?prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n {4}\}/);
const light = tokensOf(lightBlock);
const dark = { ...light, ...tokensOf(darkBlock) };

const channels = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

function luminance(rgb) {
  const [red, green, blue] = rgb.map((value) => value / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(left, right) {
  const [low, high] = [luminance(left), luminance(right)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

const mixed = (over, share, under) => channels(over).map((value, index) => value * share + channels(under)[index] * (1 - share));
const AA_SMALL_TEXT = 4.5;

test("small accent text is readable on every background the site puts it on, in both color schemes", () => {
  for (const [scheme, tokens] of Object.entries({ light, dark })) {
    const text = channels(tokens["--accent-text"]);
    for (const background of ["--bg", "--card"]) {
      for (const tint of [0, 0.16]) {
        const ratio = contrast(text, mixed(tokens["--accent"], tint, tokens[background]));
        assert.ok(ratio >= AA_SMALL_TEXT, `${scheme}: ${ratio.toFixed(2)} on ${background} with ${tint} accent`);
      }
    }
  }
  assert.deepEqual([...css.matchAll(/(?<![-\w])color: var\(--accent\)/g)].length, 0, "use --accent-text for text");
});

test("white text is readable across every blue button and band", () => {
  const colorsOf = (value) => value.replace(/var\((--[\w-]+)\)/g, (_, name) => light[name]).match(/#[0-9a-f]{6}/g);
  for (const token of ["--accent-fill", "--accent-band", "--accent-deep", "--accent-ink"]) {
    for (const color of colorsOf(light[token])) {
      const ratio = contrast([255, 255, 255], channels(color));
      assert.ok(ratio >= AA_SMALL_TEXT, `${token}: white on ${color} is ${ratio.toFixed(2)}`);
    }
  }
  const rules = [...stylesheet.matchAll(/([^{};]+)\{([^{}]*)\}/g)];
  const paleFills = rules.filter(([, , body]) => /background: var\(--accent\)/.test(body) && /(?<![-\w])color: #fff/.test(body));
  assert.deepEqual(paleFills.map(([, selector]) => selector.trim()), []);
});
