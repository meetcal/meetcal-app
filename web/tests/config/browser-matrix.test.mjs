import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const playwright = await read("../../playwright.config.ts");
const workflow = await read("../../../.github/workflows/web.yml");

const projects = [...playwright.matchAll(/^ {6}name: "([\w-]+)"/gm)].map((match) => match[1]);
const selections = [...workflow.matchAll(/^ +select: (.+)$/gm)].map((match) => match[1]);

function shardsOf(project) {
  return selections
    .filter((selection) => selection.split(" ").includes(`--project=${project}`))
    .map((selection) => selection.match(/--shard=(\S+)/)?.[1] ?? "1/1");
}

test("CI runs every Playwright project once, in full", () => {
  assert.ok(projects.length >= 5, `read only ${projects.length} projects from playwright.config.ts`);
  for (const project of projects) {
    const shards = shardsOf(project);
    const total = shards.length;
    const expected = Array.from({ length: total }, (_, index) => `${index + 1}/${total}`);
    assert.ok(total > 0, `web.yml runs no browser test for ${project}`);
    assert.deepEqual(shards.sort(), expected, `web.yml does not run every shard of ${project}`);
  }
});

test("CI names no Playwright project that does not exist", () => {
  const selected = selections.flatMap((selection) => [...selection.matchAll(/--project=(\S+)/g)].map((match) => match[1]));
  assert.deepEqual(selected.filter((project) => !projects.includes(project)), []);
});
