/** @jest-environment node */
import { join } from 'node:path';

import { convexSources, registeredDeclarationsOf } from '../chaos-coverage';
import { callsIn, isCaller, repositoryUncalledFunctions, uncalledFunctions, undocumentedMigrations } from './convex-callers';

const ROOT = join(__dirname, '..', '..');

const registered = (name: string, body = '') => `export const ${name} = internalMutation({\n  handler: async (ctx) => {\n    ${body}\n  },\n});\n`;
const migrations = (...declarations: string[]) => [{ module: 'migrations', text: declarations.join('\n') }];

describe('the registered Convex functions', () => {
  it('each have a caller, or a doc that says when to run them by hand', () => {
    expect(repositoryUncalledFunctions(ROOT)).toEqual([]);
  });

  it('are found in every kind of module', () => {
    const names = convexSources(ROOT).flatMap(({ module, text }) => registeredDeclarationsOf(text).map(({ name }) => `${module}:${name}`));
    expect(names).toEqual(expect.arrayContaining(['results:wrapped', 'reference:standards', 'ingest/records:upsertRecords', 'scrapers/lifters:run', 'users:preferences']));
  });
});

describe('registeredDeclarationsOf', () => {
  it('knows every wrapper that registers a function, so none goes unchecked', () => {
    const declared = /^export const (\w+)\s*=\s*\w+\s*\(\s*\{\s*(?:args|returns|handler)\b/gm;
    const unread = convexSources(ROOT).flatMap(({ module, text }) => {
      const known = new Set(registeredDeclarationsOf(text).map(({ name }) => name));
      return [...text.matchAll(declared)].map(([, name = '']) => name).filter((name) => !known.has(name)).map((name) => `${module}:${name}`);
    });
    expect(unread).toEqual([]);
  });
});

describe('uncalledFunctions', () => {
  it('reports a function nothing names', () => {
    expect(uncalledFunctions(migrations(registered('forgotten')), [], [])).toEqual(['migrations:forgotten']);
  });

  it.each([
    ['a client', ["run('migrations:used')"], []],
    ['a script', ['internal.migrations.used'], []],
    ['a doc', [], ['Run `npx convex run migrations:used` by hand.']],
  ])('accepts a function %s names', (_name, callers, docs) => {
    expect(uncalledFunctions(migrations(registered('used')), callers, docs)).toEqual([]);
  });

  it('reports a function only its own next page schedules', () => {
    const paged = registered('paged', 'await ctx.scheduler.runAfter(0, internal.migrations.paged, {});');
    expect(uncalledFunctions(migrations(paged), [], [])).toEqual(['migrations:paged']);
  });

  it('reports functions that call only each other, and accepts them all once one is called', () => {
    const pair = migrations(registered('first', 'internal.migrations.second'), registered('second', 'internal.migrations.first'));
    expect(uncalledFunctions(pair, [], [])).toEqual(['migrations:first', 'migrations:second']);
    expect(uncalledFunctions(pair, ["'migrations:second'"], [])).toEqual([]);
  });

  it('accepts a call from a Convex helper or cron, which is not registered', () => {
    const cron = { module: 'crons', text: 'crons.daily(internal.migrations.used);\n' };
    expect(uncalledFunctions([...migrations(registered('used')), cron], [], [])).toEqual([]);
  });

  it('names a function by the module that publishes it', () => {
    const sources = [{ module: 'ingest', text: "export * from './ingest/meets';\n" }, { module: 'ingest/meets', text: registered('setStatus') }];
    expect(uncalledFunctions(sources, [], [])).toEqual(['ingest:setStatus']);
    expect(uncalledFunctions(sources, ["'ingest:setStatus'"], [])).toEqual([]);
  });
});

describe('callsIn', () => {
  it.each([
    "export const PREMIUM_FUNCTIONS = [\n  'reference:unused',\n] as const;",
    "export const PREMIUM_QUERY_FUNCTIONS: ReadonlySet<string> = new Set([\n  'reference:unused',\n]);",
    'pub const SUBSCRIPTION_FUNCTIONS: &[&str] = &[\n    "reference:unused",\n];',
    'static let premiumFunctions: Set<String> = [\n    "reference:unused",\n]',
    "export const ENFORCED_FROM_THE_START: ReadonlySet<string> = new Set(['reference:unused']);",
  ])('leaves out a list of premium functions: %s', (list) => {
    expect(callsIn(`${list}\nrun("reference:used")`)).toEqual(['reference:used']);
  });

  it('leaves out the tests inside a Rust file, and reads what follows them', () => {
    const rust = 'fn a() {\n    run("reference:used");\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn b() {\n        run("reference:unused");\n    }\n}\n\nfn c() {\n    run("reference:alsoUsed");\n}\n';
    expect(callsIn(rust)).toEqual(['reference:alsoUsed', 'reference:used']);
  });
});

describe('isCaller', () => {
  it.each([
    ['src/lib/api/meets-api.ts', true],
    ['web/src/utils/api/catalog.rs', true],
    ['plugins/ios-app-intents/MeetCalAPI.swift', true],
    ['src/lib/api/meets-api.test.ts', false],
    ['src/test-support/fresh-answer.ts', false],
    ['web/src/utils/api/tests.rs', false],
    ['crates/meetcal-wire/src/query.rs', true],
    ['crates/meetcal-wire/src/testing/fixture.rs', false],
    ['convex-tests/meets.test.ts', false],
  ])('%s: %s', (path, expected) => {
    expect(isCaller(path)).toBe(expected);
  });
});

describe('undocumentedMigrations', () => {
  it('reports a migration docs/backend.md does not name, though a script calls it', () => {
    const sources = [...migrations(registered('kept'), registered('finished')), { module: 'ingest/meets', text: registered('upsertMeets') }];
    expect(undocumentedMigrations(sources, 'Run `npx convex run migrations:kept` by hand.')).toEqual(['migrations:finished']);
  });
});
