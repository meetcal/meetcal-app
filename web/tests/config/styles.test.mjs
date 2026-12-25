import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
const source = new URL("../../src/", import.meta.url);
const views = await Promise.all(
  (await readdir(source, { recursive: true }))
    .filter((path) => path.endsWith(".rs"))
    .map(async (path) => [path, await readFile(new URL(path, source), "utf8")]),
);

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
