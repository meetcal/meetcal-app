import { join } from 'node:path';

import { convexSources } from './chaos-coverage';
import { convexEffectProblems, MODULES_THAT_ALREADY_LOAD_EFFECT } from './convex-effect-modules';

const QUERY = 'export const list = query({ args: {}, handler: async () => [] });\n';
const EFFECT = "import * as Effect from 'effect/Effect';\n";

const problemsWith = (modules: Record<string, string>, allowed: string[] = []) =>
  convexEffectProblems(Object.entries(modules).map(([module, text]) => ({ module, text })), allowed);

describe('convexEffectProblems', () => {
  it.each(['query', 'mutation', 'internalQuery', 'internalMutation', 'premiumQuery'])('reports a file with a %s that imports Effect', (kind) => {
    expect(problemsWith({ meets: `${EFFECT}export const list = ${kind}({});\n` })).toEqual([expect.stringContaining('convex/meets.ts')]);
  });

  it.each([
    ['has a declared type', 'export const list: Listed = query({});'],
    ['is exported further down', 'const list = query({});\nexport { list };'],
    ['is the default export', 'export default query({});'],
  ])('reports a query that %s', (_, query) => {
    expect(problemsWith({ meets: `${EFFECT}${query}\n` })).toEqual([expect.stringContaining('convex/meets.ts')]);
  });

  it('reports a file that passes on the queries of another, for what else it loads', () => {
    const problems = problemsWith({ ingest: "export * from './ingest/meets';\nexport * from './ingest/sync';\n", 'ingest/meets': QUERY, 'ingest/sync': EFFECT });
    expect(problems).toEqual([expect.stringContaining('convex/ingest > convex/ingest/sync > effect/Effect')]);
  });

  it('names the files between the query and Effect', () => {
    const problems = problemsWith({
      'views/meets': `import { read } from '../lib/read';\n${QUERY}`,
      'lib/read': "export * from './attempts';\n",
      'lib/attempts': EFFECT,
    });
    expect(problems).toEqual([expect.stringContaining('convex/views/meets > convex/lib/read > convex/lib/attempts > effect/Effect')]);
  });

  it('accepts a file that takes only types from one that loads Effect', () => {
    const effects = { 'lib/effects': EFFECT };
    expect(problemsWith({ ...effects, meets: `import type { Failure } from './lib/effects';\n${QUERY}` })).toEqual([]);
    expect(problemsWith({ ...effects, meets: `import { type Failure } from './lib/effects';\n${QUERY}` })).toEqual([]);
  });

  it('accepts Effect in a file with only actions', () => {
    expect(problemsWith({ sync: `${EFFECT}export const run = internalAction({});\n` })).toEqual([]);
  });

  it('reads files that import each other', () => {
    expect(problemsWith({ a: `import { b } from './b';\n${QUERY}`, b: "import { a } from './a';\n" })).toEqual([]);
  });

  it('accepts a listed file, and reports one that no longer needs its place', () => {
    expect(problemsWith({ meets: `${EFFECT}${QUERY}` }, ['meets'])).toEqual([]);
    expect(problemsWith({ meets: QUERY }, ['meets'])).toEqual([expect.stringContaining('remove it')]);
    expect(problemsWith({}, ['meets'])).toEqual([expect.stringContaining('remove it')]);
  });
});

it('finds no new query or mutation in this repository that loads Effect', () => {
  expect(convexEffectProblems(convexSources(join(__dirname, '..')), MODULES_THAT_ALREADY_LOAD_EFFECT)).toEqual([]);
});
