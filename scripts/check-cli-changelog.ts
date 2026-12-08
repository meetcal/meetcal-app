import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CLI_CHANGELOG_PATH,
  NO_CHANGELOG_TRAILER,
  branchChangelogVerdict,
  releaseChangelogVerdict,
  type ChangelogVerdict,
} from './check/cli-changelog';

const ROOT = join(__dirname, '..');
const DEFAULT_BASE_REF = 'origin/master';
const USAGE = 'Usage: bun scripts/check-cli-changelog.ts branch [--base <ref>] | release <version>';

const git = (...args: string[]): string => {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`git could not start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
};

const nulSeparated = (output: string) => output.split('\0').filter(Boolean);

const changelogAt = (commit: string): string => {
  const result = spawnSync('git', ['show', `${commit}:${CLI_CHANGELOG_PATH}`], { cwd: ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout : '';
};

function checkBranch(baseRef: string): ChangelogVerdict {
  const base = git('merge-base', baseRef, 'HEAD').trim();
  const changedPaths = [
    ...nulSeparated(git('diff', '--name-only', '-z', '--no-renames', base)),
    ...nulSeparated(git('ls-files', '--others', '--exclude-standard', '-z')),
  ];
  const trailerValues = git('log', `--format=%(trailers:key=${NO_CHANGELOG_TRAILER},valueonly,separator=%x00)%x00`, `${base}..HEAD`)
    .split('\0')
    .filter((value) => value.trim() !== '');
  return branchChangelogVerdict({
    changedPaths,
    baseChangelog: changelogAt(base),
    headChangelog: readFileSync(join(ROOT, CLI_CHANGELOG_PATH), 'utf8'),
    trailerValues,
  });
}

const checkRelease = (version: string): ChangelogVerdict =>
  releaseChangelogVerdict(readFileSync(join(ROOT, CLI_CHANGELOG_PATH), 'utf8'), version.replace(/^cli-v/, ''));

function verdictOf(argv: readonly string[]): ChangelogVerdict | null {
  const [mode, ...rest] = argv;
  if (mode === 'branch' && rest.length === 0) return checkBranch(DEFAULT_BASE_REF);
  if (mode === 'branch' && rest.length === 2 && rest[0] === '--base' && rest[1]) return checkBranch(rest[1]);
  if (mode === 'release' && rest.length === 1 && rest[0]) return checkRelease(rest[0]);
  return null;
}

function main(argv: string[]): void {
  const verdict = verdictOf(argv);
  if (verdict === null) {
    console.error(USAGE);
    process.exit(2);
  }
  if (verdict.ok) {
    console.log(`[cli-changelog] ${verdict.reason}`);
    return;
  }
  console.error(`[cli-changelog] ${verdict.problem}`);
  process.exitCode = 1;
}

main(process.argv.slice(2));
