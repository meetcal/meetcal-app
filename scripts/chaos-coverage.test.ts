import { join } from 'node:path';

import {
  CHAOS_COVERAGE_EXEMPTIONS_PATH,
  CHAOS_WORLD_PATH,
  chaosCoverageProblems,
  chaosSourcePaths,
  exemptionsOf,
  functionsReferencedIn,
  mutationsOf,
  repositoryChaosCoverageProblems,
} from './chaos-coverage';

const REPOSITORY_ROOT = join(__dirname, '..');

describe('chaos coverage', () => {
  it('lists public and internal mutations under the name their module is published as', () => {
    const sources = [
      { module: 'ingest', text: "export * from './ingest/results';\n" },
      {
        module: 'ingest/results',
        text: [
          'export const upsertLiftingResults = internalMutation({',
          'export const resultKey = (row) => row.meet;',
          'export const listResults = internalQuery({',
        ].join('\n'),
      },
      { module: 'users', text: 'export const putSavedSession = mutation({\nexport const savedSessions = query({' },
      { module: 'entitlements', text: 'export const refresh = action({' },
    ];
    expect(mutationsOf(sources)).toEqual(['ingest:upsertLiftingResults', 'users:putSavedSession']);
  });

  it('reads nested, line-wrapped and quoted function references', () => {
    const source = [
      'await t.mutation(internal.ingest.upsertLiftingResults, {});',
      'await t.action(internal',
      '  .scrapers',
      '  .lifters',
      '  .run, {});',
      "const STEPS = ['views:deleteHints', 'not a function name'];",
    ].join('\n');
    expect(functionsReferencedIn(source)).toEqual([
      'ingest:upsertLiftingResults',
      'scrapers/lifters:run',
      'scrapers:lifters',
      'views:deleteHints',
    ]);
  });

  it('refuses a mutation no suite reaches and the list does not name', () => {
    expect(chaosCoverageProblems(['users:putSavedSession'], new Set(), {})).toEqual([
      `users:putSavedSession is a mutation no chaos suite reaches: drive it from a convex-tests/chaos/*.chaos.integration.test.ts suite (add its writes to the suite's commands, as the ones there do). ${CHAOS_COVERAGE_EXEMPTIONS_PATH} only holds mutations older than this check; do not add to it`,
    ]);
  });

  it('accepts a mutation the list names with a reason, and refuses one without a reason', () => {
    expect(chaosCoverageProblems(['users:putSavedSession'], new Set(), { 'users:putSavedSession': 'Not driven yet' })).toEqual([]);
    expect(chaosCoverageProblems(['users:putSavedSession'], new Set(), { 'users:putSavedSession': ' ' })).toEqual([
      `users:putSavedSession needs a reason in ${CHAOS_COVERAGE_EXEMPTIONS_PATH}`,
    ]);
  });

  it('refuses list entries a suite now reaches or that are no longer mutations', () => {
    expect(
      chaosCoverageProblems(['users:putSavedSession'], new Set(['users:putSavedSession']), {
        'users:putSavedSession': 'Not driven yet',
        'users:retired': 'Not driven yet',
      }),
    ).toEqual([
      `users:putSavedSession is reached by a chaos suite now: remove it from ${CHAOS_COVERAGE_EXEMPTIONS_PATH}`,
      `users:retired is no longer a mutation: remove it from ${CHAOS_COVERAGE_EXEMPTIONS_PATH}`,
    ]);
  });

  it('refuses an exemptions file that is not an object of names and reasons', () => {
    expect(() => exemptionsOf('["users:putSavedSession"]')).toThrow(CHAOS_COVERAGE_EXEMPTIONS_PATH);
    expect(exemptionsOf('{"users:putSavedSession": 3}')).toEqual({ 'users:putSavedSession': '' });
  });

  it('reads every chaos suite and the shared chaos world', () => {
    const paths = chaosSourcePaths(REPOSITORY_ROOT);
    expect(paths).toContain(CHAOS_WORLD_PATH);
    expect(paths).toContain('convex-tests/chaos/viewsRefresh.chaos.integration.test.ts');
    expect(paths.every((path) => path === CHAOS_WORLD_PATH || path.endsWith('.chaos.integration.test.ts'))).toBe(true);
  });
});

it('drives every mutation from a chaos suite or lists it with a reason', () => {
  expect(repositoryChaosCoverageProblems(REPOSITORY_ROOT)).toEqual([]);
});
