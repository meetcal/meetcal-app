import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Fields = Record<string, unknown>;
type Fixture = { function: string; encoding: "value" | "jsonText"; answers: Array<{ args: Fields; body: unknown }> };
type KeySets = Map<string, string[][]>;

const FIXTURES = join(process.cwd(), "../fixtures/wire");
const loaded = new Map<string, Fixture>();

export const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fixtureOf(fn: string): Fixture {
  const known = loaded.get(fn);
  if (known) return known;
  const file = join(FIXTURES, `${fn.replace(":", ".")}.json`);
  if (!existsSync(file)) {
    throw new Error(`${fn} has no recorded answer in fixtures/wire: the website does not read it, or the recorder is missing it`);
  }
  const fixture: Fixture = JSON.parse(readFileSync(file, "utf8"));
  loaded.set(fn, fixture);
  return fixture;
}

export const isJsonText = (fn: string) => fixtureOf(fn).encoding === "jsonText";

export function wireAnswer(fn: string, args: Fields = {}): unknown {
  const answer = fixtureOf(fn).answers.find((recorded) =>
    Object.entries(args).every(([key, value]) => JSON.stringify(recorded.args[key]) === JSON.stringify(value)),
  );
  if (!answer) throw new Error(`${fn} has no recorded answer for ${JSON.stringify(args)}`);
  return structuredClone(answer.body);
}

export function wireRow(fn: string, overrides: Fields = {}, at = "", args: Fields = {}): Fields {
  const firstOf = (value: unknown) => (Array.isArray(value) ? value[0] : value);
  let row = firstOf(wireAnswer(fn, args));
  for (const field of at === "" ? [] : at.split(".")) row = isFields(row) ? firstOf(row[field]) : undefined;
  if (!isFields(row)) throw new Error(`${fn} has no recorded row${at === "" ? "" : ` at ${at}`}`);
  const unknown = Object.keys(overrides).filter((key) => !(key in row));
  if (unknown.length > 0) throw new Error(`${fn} never sends ${unknown.join(", ")}`);
  return { ...row, ...overrides };
}

function parsedJson(value: string): unknown {
  if (!/^\s*[[{]/.test(value)) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function collectKeySets(value: unknown, path: string, into: KeySets) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeySets(item, `${path}[]`, into);
  } else if (isFields(value)) {
    const here = typeof value.kind === "string" ? `${path}<${value.kind}>` : path;
    into.set(here, [...(into.get(here) ?? []), Object.keys(value)]);
    for (const [key, field] of Object.entries(value)) collectKeySets(field, `${here}.${key}`, into);
  } else if (typeof value === "string") {
    const parsed = parsedJson(value);
    if (parsed !== undefined) collectKeySets(parsed, path, into);
  }
}

const recordedKeys = new Map<string, KeySets>();

function recordedKeySets(fn: string): KeySets {
  const known = recordedKeys.get(fn);
  if (known) return known;
  const recorded: KeySets = new Map();
  for (const { body } of fixtureOf(fn).answers) collectKeySets(body, "", recorded);
  recordedKeys.set(fn, recorded);
  return recorded;
}

export function assertRecordedKeys(fn: string, answer: unknown) {
  const recorded = recordedKeySets(fn);
  const mocked: KeySets = new Map();
  collectKeySets(answer, "", mocked);
  const problems = new Set<string>();
  for (const [path, keySets] of mocked) {
    const known = recorded.get(path);
    if (!known) continue;
    const allowed = new Set(known.flat());
    const required = [...allowed].filter((key) => known.every((keys) => keys.includes(key)));
    const place = path === "" ? "the answer" : path;
    for (const keys of keySets) {
      for (const key of required) if (!keys.includes(key)) problems.add(`${place} lacks ${key}`);
      for (const key of keys) if (!allowed.has(key)) problems.add(`${place} has ${key}, which Convex never sends`);
    }
  }
  if (problems.size > 0) {
    throw new Error(`The mocked answer of ${fn} is not what Convex sends: ${[...problems].join("; ")}`);
  }
}
