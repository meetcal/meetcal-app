import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DUPLICATE_BUDGETS_PATH, DUPLICATE_SCOPES, filesInScope } from './duplicates';
import { APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI, matchesGlob, SUITE_INPUTS, type Suite } from './plan';

const ROOT = join(__dirname, '..', '..');
const EVENTS = ['push', 'pull_request'] as const;

const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

const anyFileMatching = (glob: string) => glob.replaceAll('**', 'any/file').replaceAll('*', 'any');

const reads = (suite: Suite, path: string) => SUITE_INPUTS[suite].some((glob) => matchesGlob(path, glob));

function pathFilters(workflow: string, event: (typeof EVENTS)[number]): string[] {
  const source = readFileSync(join(ROOT, '.github', 'workflows', workflow), 'utf8');
  const line = new RegExp(`^  ${event}:\\n(?:    .*\\n)*?    paths: (\\[.*\\])$`, 'm').exec(source)?.[1];
  if (line === undefined) throw new Error(`${workflow} has no one-line paths filter for ${event}`);
  const filters: unknown = JSON.parse(line);
  if (!Array.isArray(filters) || !filters.every((filter) => typeof filter === 'string')) throw new Error(`${workflow}: ${event} paths is not a list of strings`);
  return filters;
}

const triggers = (filters: readonly string[], path: string) =>
  filters.reduce((hit, filter) => (filter.startsWith('!') ? hit && !matchesGlob(path, filter.slice(1)) : hit || matchesGlob(path, filter)), false);

const OWN_FOLDER_WORKFLOWS: readonly [string, Suite][] = [
  ['wire.yml', 'wire'],
  ['web.yml', 'web'],
  ['cli.yml', 'cli'],
];

const MEASURES_PART_OF_A_SUITE: readonly [string, Suite][] = [
  ['app-bundle.yml', 'app'],
  ['cli-size.yml', 'cli'],
];

describe('workflow path filters', () => {
  it.each(OWN_FOLDER_WORKFLOWS)('trigger %s on exactly the inputs the plan gives the %s suite, and on itself', (workflow, suite) => {
    for (const event of EVENTS) {
      expect(pathFilters(workflow, event).sort()).toEqual([...SUITE_INPUTS[suite], `.github/workflows/${workflow}`].sort());
    }
  });

  it('run CI on every app input, tracked or new', () => {
    const appInputs = [...tracked, ...SUITE_INPUTS.app.map(anyFileMatching)].filter((path) => reads('app', path));
    for (const event of EVENTS) {
      expect(appInputs.filter((path) => !triggers(pathFilters('ci.yml', event), path))).toEqual([]);
    }
  });

  it('run CI on exactly the website and CLI files its tests read', () => {
    for (const event of EVENTS) {
      const named = pathFilters('ci.yml', event).filter((filter) => /^(?:web|cli|crates)\//.test(filter));
      expect(named.sort()).toEqual([...APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI].sort());
    }
  });

  it('compare duplicated code when any compared file, budget or tool changes', () => {
    const compared = DUPLICATE_SCOPES.flatMap((scope) => filesInScope(scope, tracked));
    const inputs = [...compared, DUPLICATE_BUDGETS_PATH, 'scripts/check/duplicates.ts', 'scripts/check/plan.ts', 'package.json', 'bun.lock'];
    for (const event of EVENTS) {
      expect(inputs.filter((path) => !triggers(pathFilters('duplicate-code.yml', event), path))).toEqual([]);
    }
  });

  it("skip CI only for files the shared crate's, the website's or the CLI's workflow checks instead", () => {
    for (const event of EVENTS) {
      const skipped = tracked.filter((path) => !triggers(pathFilters('ci.yml', event), path));
      const unchecked = skipped.filter(
        (path) => path !== '.github/workflows/cli-release.yml' && !OWN_FOLDER_WORKFLOWS.some(([workflow]) => triggers(pathFilters(workflow, event), path)),
      );
      expect(unchecked).toEqual([]);
    }
  });

  it.each(MEASURES_PART_OF_A_SUITE)('trigger %s only on inputs of the %s suite it measures', (workflow, suite) => {
    for (const event of EVENTS) {
      const filters = pathFilters(workflow, event).filter((filter) => filter !== `.github/workflows/${workflow}`);
      expect(filters.filter((filter) => !reads(suite, anyFileMatching(filter)))).toEqual([]);
    }
  });
});
