import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listTests, webkitShards } from "../../scripts/webkit-shards.mjs";
import durations from "../webkit-ms.json" with { type: "json" };

const workflow = await readFile(new URL("../../../.github/workflows/web.yml", import.meta.url), "utf8");
const selections = [...workflow.matchAll(/^ +select: (.+)$/gm)].map((match) => match[1]);

test("the six CI runners select every Playwright test exactly once per project", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "webkit-shards-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, ["scripts/webkit-shards.mjs"], { env: { ...process.env, RUNNER_TEMP: dir } });

  assert.equal(selections.length, 6);
  const selected = selections.map((args) => listTests(...args.split(" ").map((arg) => arg.replace("$RUNNER_TEMP", dir))));
  const all = listTests();
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(selected.flat().sort(), all.sort());
  assert.equal(selected.filter((tests) => tests.some((test) => test.startsWith("[desktop-webkit]"))).length, 1);
});

test("a long WebKit test gets its own runner while new tests share the other three", () => {
  const longest = Object.keys(durations).sort((a, b) => durations[b] - durations[a])[0];
  const tests = [...Array.from({ length: 12 }, (_, i) => `new test ${i}`), longest];
  const shards = webkitShards(tests);
  assert.deepEqual(shards[0].tests, [longest]);
  assert.deepEqual(shards.slice(1).map((shard) => shard.tests.length), [4, 4, 4]);
  assert.deepEqual(webkitShards(tests.reverse()), shards);
});
