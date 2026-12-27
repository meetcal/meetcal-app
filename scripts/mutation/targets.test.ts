import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  jestConfig,
  jestConfigPath,
  listedTestsOf,
  MUTATION_AREAS,
  MUTATION_TARGETS,
  mutationRuns,
  mutationTargets,
  reportPath,
  runForModule,
  runnerConcurrency,
  strykerConfig,
  strykerRunOptions,
} from './targets';
import { defined, itemAt } from '@/test-support/checked-access';

const root = resolve(__dirname, '..', '..');

type GeneratedJestConfig = { rootDir: string; testMatch: string[]; testEnvironment: string; preset: string };

const isGeneratedJestConfig = (value: unknown): value is GeneratedJestConfig =>
  typeof value === 'object' &&
  value !== null &&
  'rootDir' in value &&
  typeof value.rootDir === 'string' &&
  'preset' in value &&
  typeof value.preset === 'string' &&
  'testMatch' in value &&
  Array.isArray(value.testMatch) &&
  'testEnvironment' in value &&
  typeof value.testEnvironment === 'string';

const loadJestConfig = (tests: readonly string[]): { checkout: string; config: GeneratedJestConfig } => {
  const checkout = mkdtempSync(join(tmpdir(), 'meetcal-mutation-'));
  try {
    copyFileSync(join(root, 'package.json'), join(checkout, 'package.json'));
    mkdirSync(join(checkout, '.mutation'));
    const configPath = join(checkout, '.mutation', 'run.jest.config.js');
    writeFileSync(configPath, jestConfig(tests));
    const printed = execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(process.argv[1])))', configPath], { encoding: 'utf8' });
    const config: unknown = JSON.parse(printed);
    if (!isGeneratedJestConfig(config)) throw new Error('The generated Jest config has no rootDir, preset, testMatch or testEnvironment');
    return { checkout, config };
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
};

describe('mutation targets', () => {
  it('lists modules and tests that exist, each module with at least one test', () => {
    for (const area of MUTATION_AREAS) {
      const modules = Object.entries(MUTATION_TARGETS[area]);
      expect(modules.length).toBeGreaterThan(0);
      for (const [module, tests] of modules) {
        expect(existsSync(join(root, module))).toBe(true);
        expect(tests.length).toBeGreaterThan(0);
        for (const test of tests) {
          expect(test).toMatch(/\.test\.tsx?$/);
          expect(existsSync(join(root, test))).toBe(true);
        }
      }
    }
  });

  it('puts each module in exactly one area and runs one Stryker run per area, in area order', () => {
    const modules = MUTATION_AREAS.flatMap((area) => Object.keys(MUTATION_TARGETS[area]));
    expect(new Set(modules).size).toBe(modules.length);
    expect(mutationRuns(MUTATION_AREAS).map((run) => run.name)).toEqual([...MUTATION_AREAS]);
    expect(mutationRuns(['backend', 'access']).map((run) => run.name)).toEqual(['access', 'backend']);
    expect(mutationTargets()).toEqual([...modules].sort());
  });

  it('runs an area against the union of its modules’ listed tests', () => {
    const access = itemAt(mutationRuns(['access']), 0);
    expect(access.mutate).toEqual(['convex/accessPass.ts', 'convex/apiTokens.ts', 'convex/entitlements.ts', 'convex/lib/access.ts']);
    expect(access.tests).toEqual([...new Set(Object.values(MUTATION_TARGETS.access).flat())].sort());
  });

  it('mutates a single module against only its own listed tests', () => {
    const run = defined(runForModule('convex/accessPass.ts') ?? undefined, 'the accessPass run');
    expect(run).toEqual({ name: 'module', mutate: ['convex/accessPass.ts'], tests: ['convex-tests/accessPass.test.ts'] });
    expect(listedTestsOf('convex/lib/names.ts')).toEqual(['convex-tests/names.property.test.ts', 'convex-tests/normalize.test.ts', 'convex-tests/search.test.ts', 'convex-tests/wrapped.test.ts']);
    expect(runForModule('convex/schema.ts')).toBeNull();
  });
});

describe('generated configs', () => {
  const run = itemAt(mutationRuns(['time']), 0);

  it('selects exactly the listed tests with the repository Jest config, rooted one level above the generated file', () => {
    const { checkout, config } = loadJestConfig(run.tests);
    expect(config.rootDir).toBe(checkout);
    expect(config.preset).toBe('jest-expo');
    expect(config.testMatch).toEqual(run.tests.map((test) => `<rootDir>/${test}`));
    expect(config.testEnvironment).toBe(join(checkout, 'jest', 'device-timezone-environment.js'));
  });

  it('writes each run’s report under reports/mutation, judges every mutant afresh, and finds no related tests', () => {
    expect(strykerRunOptions(run, 3)).toEqual({
      mutate: [...run.mutate],
      concurrency: 3,
      jest: { projectType: 'custom', configFile: jestConfigPath(run), enableFindRelatedTests: false },
      jsonReporter: { fileName: 'reports/mutation/time.json' },
      htmlReporter: { fileName: 'reports/mutation/time.html' },
      incremental: false,
    });
    expect(reportPath(run)).toBe('reports/mutation/time.json');
    expect(jestConfigPath(run)).toBe('.mutation/time.jest.config.js');
  });

  it('builds each run’s Stryker config on the shared base config', () => {
    const source = strykerConfig(run, 2);
    expect(source).toContain("import base from '../stryker.config.mjs';");
    expect(source).toContain('export default { ...base, ');
    const base = readFileSync(join(root, 'stryker.config.mjs'), 'utf8');
    for (const shared of ["testRunner: 'jest'", "coverageAnalysis: 'perTest'", "tempDirName: '.mutation/sandbox'", 'break: null', "'!/.mutation/*.jest.config.js'"]) {
      expect(base).toContain(shared);
    }
  });

  it('runs two workers unless MUTATION_CONCURRENCY names a bounded count', () => {
    expect(runnerConcurrency(undefined)).toBe(2);
    expect(runnerConcurrency('')).toBe(2);
    expect(runnerConcurrency('4')).toBe(4);
    for (const refused of ['0', '17', '2.5', 'many']) expect(() => runnerConcurrency(refused)).toThrow('from 1 to 16');
  });
});
