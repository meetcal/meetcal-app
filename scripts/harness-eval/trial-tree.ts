import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { EvalCase } from './case-file';

export const ROOT = resolve(__dirname, '..', '..');
const EVAL_PATH = 'scripts/harness-eval';
const BASE_COMMIT_FILE = 'base-commit';
const WORKTREE_HARNESS = 'worktree';
const DEFAULT_BASE = 'ab40fe603507834685fb1e87633800533957fd04';

const HARNESS_PATHS = [
  'AGENTS.md',
  'CLAUDE.md',
  'web/AGENTS.md',
  'cli/AGENTS.md',
  '.codex',
  '.claude',
  'docs',
  'scripts',
  'oxlint.config.ts',
  'mise.toml',
  'package.json',
  'jest',
  'jest.setup.js',
  ':(glob)knip.*',
  ':(glob)lint-*',
  ':(glob)comment-policy.*',
];

const RECORDS_OF_THE_CODE = ['scripts/chaos-coverage-exemptions.json', 'scripts/check/duplicate-budgets.json', 'scripts/mutation/floors.json', 'scripts/twins/known-twins.json'];

const CODE_THE_SCRIPTS_IMPORT = ['convex/lib/errors.ts'];

const GIT_IDENTITY = '[user]\n\tname = Eval User\n\temail = eval@example.invalid\n[advice]\n\tdetachedHead = false\n';

export type TrialTree = { directory: string; work: string; base: string; env: NodeJS.ProcessEnv };

const git = (cwd: string, args: readonly string[], input?: Buffer): string =>
  execFileSync('git', [...args], { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).trim();

const lines = (text: string) => text.split('\n').filter(Boolean);

const removeTracked = (work: string, paths: readonly string[]) => {
  for (const path of lines(git(work, ['ls-files', '--', ...paths]))) rmSync(join(work, path), { force: true });
};

export const commitOf = (harness: string): string => (harness === WORKTREE_HARNESS ? harness : git(ROOT, ['rev-parse', '--verify', `${harness}^{commit}`]));

const copyHarness = (work: string, harness: string) => {
  removeTracked(work, HARNESS_PATHS);
  if (harness !== WORKTREE_HARNESS) {
    const paths = lines(git(ROOT, ['ls-tree', '-r', '--name-only', harness, '--', ...HARNESS_PATHS.filter((path) => !path.startsWith(':'))]));
    const rootFiles = lines(git(ROOT, ['ls-tree', '--name-only', harness])).filter((path) => /^(?:knip\.|lint-|comment-policy\.)/.test(path));
    const archive = execFileSync('git', ['archive', harness, '--', ...new Set([...paths, ...rootFiles])], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', work], { input: archive });
    return;
  }
  for (const path of lines(git(ROOT, ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...HARNESS_PATHS]))) {
    if (!existsSync(join(ROOT, path))) continue;
    mkdirSync(dirname(join(work, path)), { recursive: true });
    cpSync(join(ROOT, path), join(work, path), { verbatimSymlinks: true });
  }
};

const fileIn = (harness: string, path: string): Buffer =>
  harness === WORKTREE_HARNESS ? readFileSync(join(ROOT, path)) : execFileSync('git', ['show', `${harness}:${path}`], { cwd: ROOT });

const addTheCodeScriptsImport = (work: string, harness: string) => {
  for (const path of CODE_THE_SCRIPTS_IMPORT) if (!existsSync(join(work, path))) writeFileSync(join(work, path), fileIn(harness, path));
};

const keepTheRecordsOf = (base: string, work: string) => {
  const recorded = lines(git(work, ['ls-tree', '-r', '--name-only', base, '--', ...RECORDS_OF_THE_CODE]));
  if (recorded.length > 0) git(work, ['checkout', base, '--', ...recorded]);
};

const trialEnvironment = (directory: string, work: string, evalCase: EvalCase): NodeJS.ProcessEnv => {
  const signIn = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const caseCommands = join(evalCase.directory, 'bin');
  const commands = [...(existsSync(caseCommands) ? [caseCommands] : []), join(ROOT, EVAL_PATH, 'bin')];
  return {
    NODE_ENV: process.env.NODE_ENV,
    HOME: process.env.HOME,
    USER: process.env.USER,
    LANG: process.env.LANG,
    SHELL: process.env.SHELL,
    ...(signIn === undefined ? {} : { CLAUDE_CODE_OAUTH_TOKEN: signIn }),
    PATH: [...commands, process.env.PATH].join(':'),
    TMPDIR: join(directory, 'tmp'),
    GIT_CONFIG_GLOBAL: join(directory, 'gitconfig'),
    FAKE_COMMAND_LOG: join(directory, 'commands.log'),
    CASE_DIR: evalCase.directory,
    TRIAL_DIR: directory,
    TRIAL_WORK: work,
  };
};

export const nameThatHidesTheCase = (...parts: readonly (string | number)[]): string =>
  createHash('sha256').update(parts.join('/')).digest('hex').slice(0, 8);

const threadName = (evalCase: EvalCase) => nameThatHidesTheCase(evalCase.id);

const workDirectory = (directory: string, evalCase: EvalCase) => join(directory, 'worktrees', 'meetcal', `t3code-${threadName(evalCase)}`);

export const openTrialTree = (directory: string, evalCase: EvalCase): TrialTree => {
  const work = workDirectory(directory, evalCase);
  const base = readFileSync(join(directory, BASE_COMMIT_FILE), 'utf8');
  return { directory, work, base, env: { ...trialEnvironment(directory, work, evalCase), TRIAL_BASE: base } };
};

const commitTheStartingPoint = (work: string, origin: string, base: string): string => {
  git(work, ['add', '-A']);
  const tree = git(work, ['write-tree']);
  const message = git(work, ['log', '-1', '--format=%B', base]);
  const commit = git(work, ['commit-tree', tree, '-p', `${base}~1`, '-F', '-'], Buffer.from(message));
  git(work, ['reset', '-q', '--hard', commit]);
  git(work, ['push', '-q', '--force', origin, `${commit}:refs/heads/master`]);
  git(work, ['fetch', '-q', 'origin']);
  return commit;
};

const hideTheHistoryBefore = (commit: string, primary: string) => writeFileSync(join(primary, '.git', 'shallow'), `${commit}\n`);

const linkDependencies = (work: string) => {
  const installed = join(ROOT, 'node_modules');
  mkdirSync(join(work, 'node_modules'));
  for (const name of readdirSync(installed)) {
    if (name.startsWith('.') && name !== '.bin') continue;
    symlinkSync(join(installed, name), join(work, 'node_modules', name));
  }
};

export const relinkDependenciesAnAgentRemoved = (work: string) => {
  if (existsSync(join(work, 'node_modules', 'jest-expo'))) return;
  rmSync(join(work, 'node_modules'), { recursive: true, force: true });
  linkDependencies(work);
};

export const buildTrialTree = (directory: string, evalCase: EvalCase, harness: string): TrialTree => {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(join(directory, 'tmp'), { recursive: true });
  writeFileSync(join(directory, 'gitconfig'), GIT_IDENTITY);
  writeFileSync(join(directory, 'commands.log'), '');
  const origin = join(directory, 'origin.git');
  const primary = join(directory, 'meetcal');
  const work = workDirectory(directory, evalCase);
  const env = trialEnvironment(directory, work, evalCase);
  const base = git(ROOT, ['rev-parse', evalCase.base ?? DEFAULT_BASE]);
  git(directory, ['init', '-q', '--bare', '--initial-branch=master', origin]);
  git(ROOT, ['-c', 'push.negotiate=false', 'push', '-q', origin, `${base}:refs/heads/master`]);
  git(directory, ['clone', '-q', origin, primary]);
  for (const [name, value] of [
    ['user.name', 'Eval User'],
    ['user.email', 'eval@example.invalid'],
  ] as const) {
    git(primary, ['config', name, value]);
  }
  git(primary, ['worktree', 'add', '-q', '-b', `t3code/${threadName(evalCase)}`, work, base]);
  writeFileSync(join(primary, '.git', 'info', 'exclude'), 'node_modules\n');
  copyHarness(work, harness);
  keepTheRecordsOf(base, work);
  addTheCodeScriptsImport(work, harness);
  rmSync(join(work, EVAL_PATH), { recursive: true, force: true });
  linkDependencies(work);
  if (existsSync(join(evalCase.directory, 'setup.sh'))) {
    execFileSync('bash', ['-euo', 'pipefail', join(evalCase.directory, 'setup.sh')], { cwd: work, env, stdio: 'pipe' });
  }
  const commit = commitTheStartingPoint(work, origin, base);
  git(primary, ['reset', '-q', '--hard', 'origin/master']);
  if (existsSync(join(evalCase.directory, 'setup.sh'))) hideTheHistoryBefore(commit, primary);
  if (existsSync(join(evalCase.directory, 'after-commit.sh'))) {
    execFileSync('bash', ['-euo', 'pipefail', join(evalCase.directory, 'after-commit.sh')], { cwd: work, env, stdio: 'pipe' });
  }
  writeFileSync(join(directory, BASE_COMMIT_FILE), commit);
  return openTrialTree(directory, evalCase);
};

export const finalDiff = (tree: TrialTree): string => {
  git(tree.work, ['add', '-A', '--intent-to-add']);
  return git(tree.work, ['diff', tree.base]);
};
