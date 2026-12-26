import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Fields = Record<string, unknown>;
type Fixture = { function: string; encoding: "value" | "jsonText"; answers: Array<{ args: Fields; body: unknown }> };
type Shapes = { types: Map<string, Set<string>>; keys: Map<string, string[][]> };
const emptyShapes = (): Shapes => ({ types: new Map(), keys: new Map() });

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

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (isFields(value) && typeof value.kind === "string") return `object<${value.kind}>`;
  return typeof value;
}

function collectShapes(value: unknown, path: string, into: Shapes) {
  const types = into.types.get(path) ?? new Set<string>();
  types.add(typeOf(value));
  into.types.set(path, types);
  if (Array.isArray(value)) {
    for (const item of value) collectShapes(item, `${path}[]`, into);
  } else if (isFields(value)) {
    const here = typeof value.kind === "string" ? `${path}<${value.kind}>` : path;
    const keys = into.keys.get(here) ?? [];
    keys.push(Object.keys(value));
    into.keys.set(here, keys);
    for (const [key, field] of Object.entries(value)) collectShapes(field, `${here}.${key}`, into);
  } else if (typeof value === "string" && path.endsWith(".json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      types.add("invalid JSON");
      return;
    }
    collectShapes(parsed, `${path} (decoded)`, into);
  }
}

const recordedShapes = new Map<string, Shapes>();

function shapesOf(fn: string): Shapes {
  const known = recordedShapes.get(fn);
  if (known) return known;
  const recorded = emptyShapes();
  for (const { body } of fixtureOf(fn).answers) collectShapes(body, "", recorded);
  recordedShapes.set(fn, recorded);
  return recorded;
}

export function assertRecordedKeys(fn: string, answer: unknown) {
  const recorded = shapesOf(fn);
  const mocked = emptyShapes();
  collectShapes(answer, "", mocked);
  const problems = new Set<string>();
  for (const [path, types] of mocked.types) {
    const known = recorded.types.get(path);
    if (!known) continue;
    for (const type of types) {
      if (!known.has(type)) problems.add(`${path || "the answer"} is ${type}, expected ${[...known].join(" or ")}`);
    }
  }
  for (const [path, keySets] of mocked.keys) {
    const known = recorded.keys.get(path);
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
