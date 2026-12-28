import { basename } from 'node:path';

import {
  CLI_CHANGELOG_STEP,
  COMMENTS_STEP,
  CONVEX_CALLERS_STEP,
  CONVEX_EFFECT_STEP,
  DOC_REFERENCES_STEP,
  DUPLICATE_CODE_STEP,
  LOCAL_GATE_TEST_TIMEOUT_MS,
  planChecks,
  type CheckStep,
} from '../check/plan';

export type VerifyStep = CheckStep & { program?: string };

const MOST_RELATED_TEST_FILES = 60;

const isScript = (path: string) => /\.(?:ts|tsx|js|jsx|cjs|mjs|mts)$/.test(path);

export const isTestFile = (path: string): boolean => /\.test\.tsx?$/.test(path);

const moduleName = (path: string) => basename(path).split('.')[0] ?? '';

const testsNamedAfter = (paths: readonly string[], tests: readonly string[]): string[] => {
  const modules = new Set(paths.map(moduleName));
  return tests.filter((test) => modules.has(moduleName(test)));
};

export type TestChoice = { files: string[]; leftToGitHub: number };

export const chooseTests = (paths: readonly string[], related: readonly string[]): TestChoice => {
  if (related.length <= MOST_RELATED_TEST_FILES) return { files: [...related], leftToGitHub: 0 };
  const named = testsNamedAfter(paths, related);
  const files = (named.length > 0 ? named : [...related]).slice(0, MOST_RELATED_TEST_FILES);
  return { files, leftToGitHub: related.length - files.length };
};

const rustSteps = (label: string, cwd: string, paths: readonly string[]): VerifyStep[] => [
  ...(paths.some((path) => path.startsWith(`${cwd}/`))
    ? [
        { name: `${label} format`, command: ['cargo', 'fmt', '--all', '--', '--check'], cwd, program: 'cargo' },
        { name: `${label} clippy`, command: ['cargo', 'clippy', '--all-targets', '--locked', '--', '-D', 'warnings'], cwd, program: 'cargo' },
      ]
    : []),
  { name: `${label} tests`, command: ['cargo', 'test', '--locked'], cwd, program: 'cargo' },
];

const appSteps = (paths: readonly string[], tests: readonly string[]): VerifyStep[] => {
  const touched = paths.filter(isScript);
  const touchesSimulatedFunctions = paths.some((path) => /^(?:convex\/(?!scrapers\/)|convex-tests\/chaos\/)/.test(path));
  const touchesScrapedRows = paths.some((path) => /^(?:convex\/|convex-tests\/golden\/|scripts\/verify-scrapers)/.test(path));
  return [
    { name: 'Lint', command: ['bun', 'run', 'lint'] },
    { name: 'Typecheck', command: ['bun', 'run', 'typecheck'] },
    { name: 'Convex typecheck', command: ['bun', 'run', 'typecheck:convex'] },
    { name: 'Convex API types', command: ['bun', 'scripts/convex-api-types.ts'] },
    { name: 'Unused exports', command: ['bun', 'run', 'test:exports'] },
    ...(touched.length > 0 ? [{ name: 'Twin functions', command: ['bun', 'scripts/twins/run-twin-check.ts', ...touched] }] : []),
    ...(touched.length > 0 ? [{ name: 'Unrun Effects', command: ['bun', 'scripts/unrun-effects/run-unrun-effects-check.ts', ...touched] }] : []),
    CONVEX_EFFECT_STEP,
    { name: 'Chaos coverage', command: ['bun', 'scripts/chaos-coverage.ts'] },
    ...(tests.length > 0 ? [{ name: `Unit tests (${tests.length} files)`, command: ['bunx', 'jest', '--ci', '--watchman=false', '--maxWorkers=1', `--testTimeout=${LOCAL_GATE_TEST_TIMEOUT_MS}`, '--runTestsByPath', ...tests] }] : []),
    ...(touchesSimulatedFunctions ? [{ name: 'Convex simulation', command: ['bun', 'run', 'test:simulation'] }] : []),
    ...(touchesScrapedRows ? [{ name: 'Golden scraper snapshots', command: ['bun', 'run', 'test:scrapers'] }] : []),
  ];
};

export const verifySteps = (paths: readonly string[], tests: readonly string[]): VerifyStep[] => {
  const plan = planChecks(paths);
  return [
    ...(plan.comments ? [COMMENTS_STEP] : []),
    DOC_REFERENCES_STEP,
    CONVEX_CALLERS_STEP,
    ...(plan.suites.includes('app') ? appSteps(paths, tests) : []),
    ...(plan.suites.length > 0 ? [DUPLICATE_CODE_STEP] : []),
    ...(plan.suites.includes('wire') ? rustSteps('Shared crate', 'crates/meetcal-wire', paths) : []),
    ...(plan.suites.includes('web') ? rustSteps('Website', 'web', paths) : []),
    ...(plan.suites.includes('cli') ? [CLI_CHANGELOG_STEP, ...rustSteps('CLI', 'cli', paths)] : []),
  ];
};

const LOADED_BY_EVERY_UNIT_TEST = /^(?:jest\.setup\.js|jest\/[\w-]+\.js|babel\.config\.js|metro\/plain-effect-yields\.js|package\.json|bun\.lock)$/;

const everyUnitTest = (paths: readonly string[]): string[] => {
  const loaded = paths.filter((path) => LOADED_BY_EVERY_UNIT_TEST.test(path));
  return loaded.length > 0 ? [`every unit test, since each one loads ${loaded.join(' and ')}`] : [];
};

export const checksLeftToGitHub = (paths: readonly string[], testFilesLeft: number): string[] => [
  ...everyUnitTest(paths),
  ...(testFilesLeft > 0 ? [`${testFilesLeft} more test files that reach this change`] : []),
  ...planChecks(paths).audits.map((audit) => `the ${audit} dependency audit`),
];

export type StepResult = { name: string; outcome: 'passed' | 'failed' | 'not run'; detail: string };

export const verdict = (results: readonly StepResult[], leftToGitHub: readonly string[] = []): string => {
  const named = (outcome: StepResult['outcome']) => results.filter((result) => result.outcome === outcome).map(({ name }) => name);
  const failed = named('failed');
  const notRun = named('not run');
  const parts = [
    failed.length > 0 ? `Failed: ${failed.join(', ')}.` : `Passed ${named('passed').length} checks.`,
    ...(notRun.length > 0 ? [`Not run here: ${notRun.join(', ')}. Say so when you report; only GitHub can pass them.`] : []),
    ...(leftToGitHub.length > 0 ? [`Left to GitHub: ${leftToGitHub.join(', ')}.`] : []),
  ];
  return parts.join(' ');
};
