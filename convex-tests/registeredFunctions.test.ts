/** @jest-environment node */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { isScannedDoc } from '../scripts/check/doc-refs';
import { convexSources, functionsReferencedIn, registeredFunctionsOf } from '../scripts/chaos-coverage';

const ROOT = join(__dirname, '..');
const CALLERS = /^(?:convex|src|scripts|web\/src|cli\/src|plugins)\/.*\.(?:tsx?|rs|swift)$/;
const NOT_CALLERS = /(?:\.test\.tsx?$|^convex\/_generated\/|^src\/test-support\/)/;
const FUNCTION_NAME = /\b[a-z][\w/]*:\w+/g;

const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\n')
  .filter(Boolean);
const textOf = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const calledInCode = () => tracked.filter((path) => CALLERS.test(path) && !NOT_CALLERS.test(path)).flatMap((path) => functionsReferencedIn(textOf(path)));

const namedInDocs = () => tracked.filter(isScannedDoc).flatMap((doc) => textOf(doc).match(FUNCTION_NAME) ?? []);

const unreachedFunctions = (registered: readonly string[], reached: ReadonlySet<string>) => registered.filter((name) => !reached.has(name));

describe('the registered Convex functions', () => {
  const registered = registeredFunctionsOf(convexSources(ROOT));

  it('are found in every kind of module', () => {
    expect(registered).toEqual(expect.arrayContaining(['results:wrapped', 'reference:standards', 'ingest:upsertRecords', 'scrapers/lifters:run', 'views:rebuildAll', 'users:preferences']));
  });

  it('each have a caller in a client, in Convex or in a script, or a doc that says when to run them by hand', () => {
    const reached = new Set([...calledInCode(), ...namedInDocs()]);
    expect(unreachedFunctions(registered, reached)).toEqual([]);
  });

  it('report a function nothing names', () => {
    expect(unreachedFunctions(['meets:list', 'meets:forgotten'], new Set(['meets:list']))).toEqual(['meets:forgotten']);
  });
});
