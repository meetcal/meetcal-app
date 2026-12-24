import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import { matchesGlob } from './plan';

export const DUPLICATE_BUDGETS_PATH = 'scripts/check/duplicate-budgets.json';
export const DUPLICATE_SCOPES = ['source', 'native', 'tests'] as const;
export type DuplicateScope = (typeof DUPLICATE_SCOPES)[number];
type DuplicateBudgets = Readonly<Record<DuplicateScope, number>>;
type Clone = { first: string; second: string; lines: number };
export type Duplication = { scope: DuplicateScope; duplicatedLines: number; clones: Clone[] };

type ScopeFiles = { reads: readonly string[]; skips: readonly string[] };

const MIN_CLONE_TOKENS = 70;
const MAX_LISTED_FILES_BYTES = 64 * 1024 * 1024;
const JSCPD = resolve(__dirname, '..', '..', 'node_modules', '.bin', 'jscpd');

export const DUPLICATE_SCOPE_FILES: Readonly<Record<DuplicateScope, ScopeFiles>> = {
  source: {
    reads: ['src/**', 'convex/**', 'web/src/**', 'cli/src/**'],
    skips: ['**/*.test.ts', '**/*.test.tsx', '**/test-support/**', '**/tests/**', 'convex/_generated/**'],
  },
  native: {
    reads: ['plugins', 'targets', 'widget'].flatMap((folder) => [`${folder}/**.swift`, `${folder}/**.kt`]),
    skips: [],
  },
  tests: {
    reads: ['src/**.test.ts', 'src/**.test.tsx', 'src/test-support/**', 'convex-tests/**', 'web/tests/**', 'cli/tests/**'],
    skips: ['**/__snapshots__/**', '**/fixtures/**'],
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isLineCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const filesOnDisk = (root: string): string[] => {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: MAX_LISTED_FILES_BYTES,
  });
  if (listed.status !== 0) throw new Error(`git could not list the files to compare: ${listed.stderr}`);
  return listed.stdout.split('\0').filter((path) => path !== '' && existsSync(join(root, path)));
};

export const filesInScope = (scope: DuplicateScope, paths: readonly string[]): string[] => {
  const { reads, skips } = DUPLICATE_SCOPE_FILES[scope];
  const matchesAny = (path: string, globs: readonly string[]) => globs.some((glob) => matchesGlob(path, glob));
  return paths.filter((path) => matchesAny(path, reads) && !matchesAny(path, skips));
};

const cloneSide = (root: string, side: unknown): string => {
  if (!isRecord(side) || typeof side.name !== 'string' || !isLineCount(side.start)) throw new Error('A jscpd clone names no file and line');
  return `${relative(root, side.name)}:${side.start}`;
};

const cloneOf = (root: string, duplicate: unknown): Clone => {
  if (!isRecord(duplicate) || !isLineCount(duplicate.lines)) throw new Error('A jscpd clone has no line count');
  return { first: cloneSide(root, duplicate.firstFile), second: cloneSide(root, duplicate.secondFile), lines: duplicate.lines };
};

const duplicationOf = (root: string, scope: DuplicateScope, report: unknown): Duplication => {
  const statistics = isRecord(report) ? report.statistics : undefined;
  const total = isRecord(statistics) ? statistics.total : undefined;
  const duplicatedLines = isRecord(total) ? total.duplicatedLines : undefined;
  if (!isRecord(report) || !Array.isArray(report.duplicates) || !isLineCount(duplicatedLines)) {
    throw new Error(`jscpd gave no duplicated line count for ${scope}`);
  }
  const clones = report.duplicates.map((duplicate) => cloneOf(root, duplicate)).sort((left, right) => right.lines - left.lines);
  return { scope, duplicatedLines, clones };
};

const runJscpd = (root: string, output: string, files: readonly string[]): Promise<void> =>
  new Promise((done, fail) => {
    const args = ['--min-tokens', String(MIN_CLONE_TOKENS), '--absolute', '--reporters', 'json', '--output', output, ...files];
    const child = spawn(JSCPD, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('error', (error) => fail(new Error(`jscpd did not start (run mise run setup): ${error.message}`)));
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`jscpd exited with ${code ?? 'a signal'}`))));
  });

const measureScope = async (root: string, scope: DuplicateScope, paths: readonly string[]): Promise<Duplication> => {
  const files = filesInScope(scope, paths);
  if (files.length === 0) return { scope, duplicatedLines: 0, clones: [] };
  const output = mkdtempSync(join(tmpdir(), `meetcal-duplicates-${scope}-`));
  try {
    await runJscpd(root, output, files);
    const report: unknown = JSON.parse(readFileSync(join(output, 'jscpd-report.json'), 'utf8'));
    return duplicationOf(root, scope, report);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
};

export const measureDuplication = (folder: string): Promise<Duplication[]> => {
  const root = realpathSync(folder);
  const paths = filesOnDisk(root);
  return Promise.all(DUPLICATE_SCOPES.map((scope) => measureScope(root, scope, paths)));
};

export const parseBudgets = (source: string): DuplicateBudgets => {
  const parsed: unknown = JSON.parse(source);
  const budgetOf = (scope: DuplicateScope) => {
    const budget = isRecord(parsed) ? parsed[scope] : undefined;
    if (!isLineCount(budget)) throw new Error(`${DUPLICATE_BUDGETS_PATH}: ${scope} must be a whole number of lines`);
    return budget;
  };
  return { source: budgetOf('source'), native: budgetOf('native'), tests: budgetOf('tests') };
};

export const budgetProblem = ({ scope, duplicatedLines, clones }: Duplication, budgets: DuplicateBudgets): string | null => {
  const budget = budgets[scope];
  if (duplicatedLines === budget) return null;
  if (duplicatedLines < budget) {
    return `${scope}: ${duplicatedLines} duplicated lines, below the budget of ${budget}. Keep the improvement: set "${scope}" to ${duplicatedLines} in ${DUPLICATE_BUDGETS_PATH}.`;
  }
  return [
    `${scope}: ${duplicatedLines} duplicated lines, above the budget of ${budget}. Use a shared helper instead of the new copy. Every copy in this scope:`,
    ...clones.map(({ first, second, lines }) => `  ${lines} lines: ${first} and ${second}`),
  ].join('\n');
};

const writeBudgets = (root: string, measured: readonly Duplication[]) => {
  const budgets = Object.fromEntries(measured.map(({ scope, duplicatedLines }) => [scope, duplicatedLines]));
  writeFileSync(join(root, DUPLICATE_BUDGETS_PATH), `${JSON.stringify(budgets, null, 2)}\n`);
  console.log(`Wrote ${DUPLICATE_BUDGETS_PATH}: ${JSON.stringify(budgets)}`);
};

const runAsScript = async (argv: readonly string[]) => {
  const root = process.cwd();
  const measured = await measureDuplication(root);
  if (argv.includes('--write')) return writeBudgets(root, measured);
  const budgets = parseBudgets(readFileSync(join(root, DUPLICATE_BUDGETS_PATH), 'utf8'));
  const problems = measured.flatMap((duplication) => budgetProblem(duplication, budgets) ?? []);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`Duplicated lines match the budgets: ${measured.map(({ scope, duplicatedLines }) => `${scope} ${duplicatedLines}`).join(', ')}.`);
};

if (process.argv[1]?.endsWith('check/duplicates.ts')) void runAsScript(process.argv.slice(2));
