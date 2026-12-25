import { basename, dirname } from 'node:path';

import { COMMENTS_STEP, CONVEX_CALLERS_STEP, DOC_REFERENCES_STEP, planChecks, type CheckStep } from '../check/plan';

export type VerifyStep = CheckStep & { program?: string };

const MOST_RELATED_TEST_FILES = 60;

const isScript = (path: string) => /\.(?:ts|tsx|js|jsx|cjs|mjs|mts)$/.test(path);

export const isTestFile = (path: string): boolean => /\.test\.tsx?$/.test(path);

const modulePath = (path: string) => `${dirname(path)}/${basename(path).split('.')[0] ?? ''}`;

const testsBeside = (paths: readonly string[], tests: readonly string[]): string[] => {
  const modules = new Set(paths.map(modulePath));
  return tests.filter((test) => modules.has(modulePath(test)));
};

export type TestChoice = { files: string[]; leftToGitHub: number };

export const chooseTests = (paths: readonly string[], related: readonly string[]): TestChoice => {
  if (related.length <= MOST_RELATED_TEST_FILES) return { files: [...related], leftToGitHub: 0 };
  const files = testsBeside(paths, related);
  return { files, leftToGitHub: related.length - files.length };
};

const rustSteps = (label: string, cwd: string): VerifyStep[] => [
  { name: `${label} format`, command: ['cargo', 'fmt', '--all', '--', '--check'], cwd, program: 'cargo' },
  { name: `${label} clippy`, command: ['cargo', 'clippy', '--all-targets', '--locked', '--', '-D', 'warnings'], cwd, program: 'cargo' },
  { name: `${label} tests`, command: ['cargo', 'test', '--locked'], cwd, program: 'cargo' },
];

const appSteps = (paths: readonly string[], tests: readonly string[]): VerifyStep[] => {
  const touched = paths.filter(isScript);
  const touchesSimulatedFunctions = paths.some((path) => /^(?:convex\/(?!scrapers\/)|convex-tests\/chaos\/)/.test(path));
  return [
    { name: 'Lint', command: ['bun', 'run', 'lint'] },
    { name: 'Typecheck', command: ['bun', 'run', 'typecheck'] },
    { name: 'Convex typecheck', command: ['bun', 'run', 'typecheck:convex'] },
    { name: 'Convex API types', command: ['bun', 'scripts/convex-api-types.ts'] },
    { name: 'Unused exports', command: ['bun', 'run', 'test:exports'] },
    ...(touched.length > 0 ? [{ name: 'Twin functions', command: ['bun', 'scripts/twins/run-twin-check.ts', ...touched] }] : []),
    { name: 'Chaos coverage', command: ['bun', 'scripts/chaos-coverage.ts'] },
    ...(tests.length > 0 ? [{ name: `Unit tests (${tests.length} files)`, command: ['bunx', 'jest', '--ci', '--watchman=false', '--runTestsByPath', ...tests] }] : []),
    ...(touchesSimulatedFunctions ? [{ name: 'Convex simulation', command: ['bun', 'run', 'test:simulation'] }] : []),
  ];
};

export const verifySteps = (paths: readonly string[], tests: readonly string[]): VerifyStep[] => {
  const plan = planChecks(paths);
  return [
    ...(plan.comments ? [COMMENTS_STEP] : []),
    DOC_REFERENCES_STEP,
    CONVEX_CALLERS_STEP,
    ...(plan.suites.includes('app') ? appSteps(paths, tests) : []),
    ...(paths.some((path) => path.startsWith('web/')) ? rustSteps('Website', 'web') : []),
    ...(paths.some((path) => path.startsWith('cli/')) ? rustSteps('CLI', 'cli') : []),
  ];
};

export type StepResult = { name: string; outcome: 'passed' | 'failed' | 'not run'; detail: string };

export const verdict = (results: readonly StepResult[]): string => {
  const named = (outcome: StepResult['outcome']) => results.filter((result) => result.outcome === outcome).map(({ name }) => name);
  const failed = named('failed');
  const notRun = named('not run');
  const parts = [
    failed.length > 0 ? `Failed: ${failed.join(', ')}.` : `Passed ${named('passed').length} checks.`,
    ...(notRun.length > 0 ? [`Not run here: ${notRun.join(', ')}. Say so when you report; only GitHub can pass them.`] : []),
  ];
  return parts.join(' ');
};
