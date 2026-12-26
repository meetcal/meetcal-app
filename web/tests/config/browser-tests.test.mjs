import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertRecordedKeys, wireAnswer, wireRow } from "../e2e/support/wire.ts";

const SPECS = join(import.meta.dirname, "../e2e");
const WRITTEN_ONCE_IN_SUPPORT = {
  __authMock: "use the controls mockAuth returns",
  "new AxeBuilder(": "use expectAccessible or expectLandmarks",
  "waitForTimeout(": "use expectStays, page.clock or measureFor",
};

const helpersWrittenAgain = (source) =>
  Object.entries(WRITTEN_ONCE_IN_SUPPORT).flatMap(([text, instead]) => (source.includes(text) ? [`${text} ${instead}`] : []));

test("a browser test uses the shared helpers for the Clerk mock, accessibility and waits", () => {
  const problems = readdirSync(SPECS)
    .filter((file) => file.endsWith(".spec.ts"))
    .flatMap((file) => helpersWrittenAgain(readFileSync(join(SPECS, file), "utf8")).map((problem) => `${file}: ${problem}`));
  assert.deepEqual(problems, []);
});

test("each helper written again in a browser test is found", () => {
  for (const text of Object.keys(WRITTEN_ONCE_IN_SUPPORT)) {
    assert.equal(helpersWrittenAgain(`await page.${text}`).length, 1, text);
  }
});

test("a mocked meet without its time zone fails with the function's name", () => {
  const { time_zone: _dropped, ...meet } = wireRow("meets:completed", { name: "Meet Alpha" });
  assert.throws(() => assertRecordedKeys("meets:completed", [meet]), /meets:completed.*\[\] lacks time_zone/);
});

test("a mocked answer with a key Convex never sends fails, however deep the key is", () => {
  const recap = wireRow("results:wrapped");
  assert.throws(
    () => assertRecordedKeys("results:wrapped", { ...recap, stats: { ...recap.stats, bestJerk: 1 } }),
    /results:wrapped.*stats has bestJerk, which Convex never sends/,
  );
  assert.throws(() => wireRow("meets:completed", { nickname: "Alpha" }), /meets:completed never sends nickname/);
});

test("a mocked answer may take the shape of any recorded one, compared with those of its own kind", () => {
  for (const args of [{ query: "Avery Fixture" }, { query: "Fixture" }, { query: "Nobody Here" }]) {
    assertRecordedKeys("results:wrapped", wireAnswer("results:wrapped", args));
  }
  assert.throws(() => assertRecordedKeys("results:wrapped", { kind: "ambiguous", names: [] }), /lacks truncated/);
});

test("rows a function sends as JSON text are compared too", () => {
  const answer = wireRow("results:athlete", { json: JSON.stringify([{ name: "Ann Lee" }]) }, "", { name: "Avery Fixture" });
  assert.throws(() => assertRecordedKeys("results:athlete", answer), /results:athlete.*lacks .*event_id/);
});

test("a function without a recorded answer cannot be mocked", () => {
  assert.throws(() => assertRecordedKeys("reference:neverRecorded", []), /reference:neverRecorded has no recorded answer/);
});

test("a fixture cannot be replaced with an invented answer kind or an unrelated container", () => {
  const recap = wireRow("results:wrapped");
  for (const invalid of [
    { ...recap, kind: "madeUp" },
    { ...recap, kind: 1 },
    { ...recap, stats: null },
    { ...recap, stats: [] },
    { ...recap, stats: { ...recap.stats, bestTotal: "225" } },
    [recap],
    null,
  ]) {
    assert.throws(() => assertRecordedKeys("results:wrapped", invalid), /results:wrapped/);
  }
  const search = wireRow("results:search");
  assert.throws(() => assertRecordedKeys("results:search", { ...search, choice: { kind: "invented" } }), /choice/);
  assert.throws(() => assertRecordedKeys("meets:completed", wireRow("meets:completed")), /meets:completed/);
});

test("an athlete history must contain a JSON string of result rows", () => {
  const history = wireRow("results:athlete", {}, "", { name: "Avery Fixture" });
  for (const json of ["{bad", "text", "null", "{}", "[null]", [], null]) {
    assert.throws(() => assertRecordedKeys("results:athlete", { ...history, json }), /results:athlete.*json/);
  }
  assertRecordedKeys("results:athlete", { ...history, json: "[]" });
});

test("all recorded answers pass the same checks as browser mocks", () => {
  const wire = join(import.meta.dirname, "../../../fixtures/wire");
  for (const file of readdirSync(wire).filter((name) => name.endsWith(".json"))) {
    const fixture = JSON.parse(readFileSync(join(wire, file), "utf8"));
    for (const { body } of fixture.answers) assertRecordedKeys(fixture.function, body);
  }
});
