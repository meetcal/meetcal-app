import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import durations from "../tests/webkit-ms.json" with { type: "json" };

const playwright = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
const typicalMs = 2_000;
const desktopProject = "desktop-webkit";

export function listTests(...selection) {
  const output = execFileSync(process.execPath, [playwright, "test", "--list", "--reporter=list", ...selection], {
    encoding: "utf8",
  });
  const tests = output.trimEnd().split("\n").slice(1, -1);
  if (!tests.length || tests.length !== Number(output.match(/^Total: (\d+) /m)?.[1])) {
    throw new Error(`Incomplete Playwright test list: ${output}`);
  }
  return tests.map((line) => line.trim().replace(/:\d+:\d+ › /, " › "));
}

export function webkitShards(tests) {
  const shards = Array.from({ length: 4 }, () => ({ ms: 0, tests: [] }));
  const weight = (test) => durations[test] ?? typicalMs;
  const { desktop = [], mobile = [] } = Object.groupBy([...tests].sort(), (test) =>
    test.startsWith(`[${desktopProject}] › `) ? "desktop" : "mobile",
  );
  shards[0] = { tests: desktop, ms: desktop.reduce((sum, test) => sum + weight(test), 0) };
  for (const test of mobile.sort((a, b) => weight(b) - weight(a))) {
    const shard = shards.reduce((best, next) => next.ms < best.ms ? next : best);
    shard.tests.push(test);
    shard.ms += weight(test);
  }
  return shards;
}

if (import.meta.main) {
  const tests = listTests(`--project=${desktopProject}`, "--project=mobile-webkit");
  for (const [index, shard] of webkitShards(tests).entries()) {
    const file = `webkit-${index + 1}.txt`;
    writeFileSync(join(process.env.RUNNER_TEMP, file), shard.tests.join("\n"));
    console.log(`${file}: ${shard.tests.length} tests, ${shard.ms} ms estimated across both workers`);
  }
}
