import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

import { nulSeparated } from '../check/repository-files';
import { diffLines, type DiffLine, type DiffLines } from './diff-lines';

const READ_WHOLE_REPOSITORY = 256 * 1024 * 1024;

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: READ_WHOLE_REPOSITORY });

const linesOfNewFile = (path: string): DiffLine[] => readFileSync(path, 'utf8').split('\n').map((text, index) => ({ path, line: index + 1, text }));

export const linesChangedSinceMaster = (): DiffLines => {
  const base = git('merge-base', 'origin/master', 'HEAD').trim();
  const { added, removed } = diffLines(git('diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', base));
  const untracked = nulSeparated(git('ls-files', '--others', '--exclude-standard', '-z')).filter((path) => /\.(?:tsx?|rs|swift)$/.test(path));
  return { added: [...added, ...untracked.flatMap(linesOfNewFile)], removed };
};

export const linesThatRead = (text: string): DiffLine[] => {
  const found = spawnSync('git', ['grep', '-nF', '--untracked', '-e', text], { encoding: 'utf8', maxBuffer: READ_WHOLE_REPOSITORY });
  return found.stdout.split('\n').flatMap((hit) => {
    const [, path, line, rest] = /^([^:]+):(\d+):(.*)$/.exec(hit) ?? [];
    return path === undefined || rest === undefined ? [] : [{ path, line: Number(line), text: rest }];
  });
};

export const unmergedPaths = (): string[] => [...new Set(nulSeparated(git('diff', '--name-only', '--diff-filter=U', '-z')))];

export const whatWasChecked = (): string => {
  const commit = git('rev-parse', '--short', 'HEAD').trim();
  const uncommitted = nulSeparated(git('status', '--porcelain', '-z', '--no-renames')).length;
  return uncommitted === 0 ? `Checked commit ${commit}.` : `Checked ${commit} with ${uncommitted} uncommitted files: commit them and run again before you push.`;
};

const READ_AS_TEXT = /\.(?:rs|swift|kt|m|mm|mjs)$|^(?:web|cli|fixtures|scripts)\/.*\.json$|\/fixtures\/|^(?:plugins|targets)\/.*\.js$|^app\.config\.js$|^widget\/res\/.*\.xml$/;

const testsNaming = (text: string, ...within: readonly string[]): string[] =>
  spawnSync('git', ['grep', '-lwF', '--untracked', '-e', text, '--', ...within], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

const TESTS_THAT_BUILD_THE_PATH = [
  [/^fixtures\/wire\//, ['convex-tests/wireFixtures.test.ts', 'src/lib/api/meetcal-api.wire.test.ts']],
  [/^scripts\/mutation\/floors\.json$/, ['scripts/mutation/ratchet.test.ts']],
  [/^web\/shells\/(?:privacy|terms)\.html$/, ['convex-tests/policyAcceptances.test.ts']],
  [/^web\/shells\/terms\.html$/, ['scripts/commercial-email/footer.test.ts']],
] as const;

const SCRAPER_TESTS = 'convex-tests/scrapers/*.test.ts';

const testsOfScraperFixture = (path: string): string[] => {
  const words = basename(path).split('-');
  const namings = words.map((_, dropped) => words.slice(0, words.length - dropped).join('-')).filter((start) => start.includes('-'));
  for (const start of [basename(path), ...namings]) {
    const found = testsNaming(start, 'convex-tests/*.test.ts');
    if (found.length > 0) return found;
  }
  return globSync(SCRAPER_TESTS);
};

const testsOfFixtures = (paths: readonly string[]): string[] => [
  ...TESTS_THAT_BUILD_THE_PATH.flatMap(([pattern, tests]) => (paths.some((path) => pattern.test(path)) ? tests : [])),
  ...paths.filter((path) => path.startsWith('convex-tests/scrapers/fixtures/')).flatMap(testsOfScraperFixture),
];

const nativeFolder = (path: string): string[] => /^(?:plugins|targets)\/([^/]+)\//.exec(path)?.slice(1) ?? [];

const LINT_RULES = /^(?:lint-[\w-]+\.cjs|oxlint\.config\.ts|comment-policy\.cjs)$/;

export const lintRuleTests = (paths: readonly string[]): string[] => (paths.some((path) => LINT_RULES.test(path)) ? globSync('scripts/lint/*.test.ts') : []);

export const testsThatReadAsText = (paths: readonly string[]): string[] => {
  const names = new Set(paths.filter((path) => READ_AS_TEXT.test(path)).flatMap((path) => [basename(path), ...nativeFolder(path)]));
  const found = [...names].flatMap((name) => testsNaming(name, '*.test.ts', '*.test.tsx'));
  return [...new Set([...testsOfFixtures(paths), ...found])];
};
