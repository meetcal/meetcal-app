import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const PAGES = new URL("../../src/pages/comp_data/", import.meta.url);
const FOLLOWS_ITS_ADDRESS_BY_ITS_OWN_RULE = ["meet_center.rs"];

const pages = await Promise.all(
  (await readdir(PAGES)).filter((file) => file.endsWith(".rs")).map(async (file) => [file, await readFile(new URL(file, PAGES), "utf8")]),
);

const pagesWith = (text, allowed = []) =>
  pages.filter(([file, rust]) => rust.includes(text) && !allowed.includes(file)).map(([file]) => file);

test("a data page's form follows its address through draft_of, not an effect of its own", () => {
  assert.ok(pages.length > 10, `read only ${pages.length} pages`);
  assert.deepEqual(pagesWith("Effect::new", FOLLOWS_ITS_ADDRESS_BY_ITS_OWN_RULE), []);
  assert.deepEqual(pagesWith("Effect::new"), FOLLOWS_ITS_ADDRESS_BY_ITS_OWN_RULE);
});

test("a data page's select is ChoiceSelect, which settles before it commits a choice made with the keyboard", () => {
  assert.deepEqual(pagesWith("<select"), []);
});
