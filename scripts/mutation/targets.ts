export const MUTATION_AREAS = ['access', 'time', 'api', 'backend'] as const;
export type MutationArea = (typeof MUTATION_AREAS)[number];

export const isMutationArea = (name: string): name is MutationArea => MUTATION_AREAS.some((area) => area === name);

export const MUTATION_TARGETS: Readonly<Record<MutationArea, Readonly<Record<string, readonly string[]>>>> = {
  access: {
    'convex/lib/access.ts': ['convex-tests/access.test.ts', 'convex-tests/accessIdentity.test.ts', 'convex-tests/accessPass.test.ts'],
    'convex/accessPass.ts': ['convex-tests/accessPass.test.ts'],
    'convex/entitlements.ts': ['convex-tests/entitlements.test.ts'],
    'convex/apiTokens.ts': ['convex-tests/apiTokens.test.ts', 'convex-tests/deviceLogin.test.ts'],
  },
  time: {
    'src/utils/timezone.ts': ['src/utils/timezone.test.ts', 'src/utils/timezone.property.test.ts'],
    'src/utils/dateTime.ts': [
      'src/utils/dateTime.test.ts',
      'src/utils/dateTime.property.test.ts',
      'src/utils/dateTime.east-device.test.ts',
    ],
    'src/utils/time.ts': ['src/utils/time.test.ts', 'src/utils/time.property.test.ts'],
    'src/lib/next-session.ts': ['src/lib/next-session.test.ts', 'src/lib/next-session.property.test.ts'],
  },
  api: {
    'src/lib/api/api-meet-mappers.ts': [
      'src/lib/api/api-mappers.test.ts',
      'src/lib/api/api-meet-mappers.foreign-zones.test.ts',
      'src/lib/api/meet-package-api.test.ts',
      'src/lib/api/meetcal-api.property.test.ts',
      'src/lib/api/meetcal-api.wire.test.ts',
    ],
    'src/lib/api/api-athlete-mappers.ts': [
      'src/lib/api/api-mappers.test.ts',
      'src/lib/api/meet-package-api.test.ts',
      'src/lib/api/meetcal-api.property.test.ts',
      'src/lib/api/meetcal-api.wire.test.ts',
    ],
    'src/lib/api/transport.ts': [
      'src/lib/api/transport.test.ts',
      'src/lib/api/transport.property.test.ts',
      'src/lib/api/meetcal-api.test.ts',
      'src/lib/api/meetcal-api.network-policy.test.ts',
    ],
  },
  backend: {
    'convex/lib/plausible.ts': ['convex-tests/plausible.test.ts', 'convex-tests/sharedReaders.test.ts'],
    'convex/lib/etag.ts': ['convex-tests/etag.property.test.ts', 'convex-tests/conditionalMeetReads.test.ts'],
    'convex/lib/normalize.ts': [
      'convex-tests/normalize.test.ts',
      'convex-tests/normalize.property.test.ts',
      'convex-tests/scrapers/bwlQualifyingTotals.test.ts',
      'convex-tests/scrapers/meets.test.ts',
    ],
    'convex/lib/names.ts': ['convex-tests/names.property.test.ts', 'convex-tests/normalize.test.ts', 'convex-tests/search.test.ts', 'convex-tests/wrapped.test.ts'],
  },
};

export type MutationRun = { name: string; mutate: readonly string[]; tests: readonly string[] };

export const MUTATION_WORK_DIRECTORY = '.mutation';
export const MUTATION_REPORT_DIRECTORY = 'reports/mutation';
const MODULE_RUN_NAME = 'module';
const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 16;
const INSTRUMENTED_TEST_TIMEOUT_MS = 60_000;

const sorted = (paths: Iterable<string>): string[] => [...new Set(paths)].sort();

const areaRun = (area: MutationArea): MutationRun => ({
  name: area,
  mutate: sorted(Object.keys(MUTATION_TARGETS[area])),
  tests: sorted(Object.values(MUTATION_TARGETS[area]).flat()),
});

export const mutationRuns = (areas: readonly MutationArea[]): MutationRun[] =>
  MUTATION_AREAS.filter((area) => areas.includes(area)).map(areaRun);

export const mutationTargets = (): string[] => sorted(MUTATION_AREAS.flatMap((area) => Object.keys(MUTATION_TARGETS[area])));

export const listedTestsOf = (module: string): string[] =>
  sorted(MUTATION_AREAS.flatMap((area) => MUTATION_TARGETS[area][module] ?? []));

export const runForModule = (module: string): MutationRun | null => {
  const tests = listedTestsOf(module);
  return tests.length === 0 ? null : { name: MODULE_RUN_NAME, mutate: [module], tests };
};

export const runnerConcurrency = (value: string | undefined): number => {
  const parsed = Number(value === undefined || value === '' ? DEFAULT_CONCURRENCY : value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_CONCURRENCY) {
    throw new Error(`MUTATION_CONCURRENCY must be a whole number from 1 to ${MAX_CONCURRENCY}`);
  }
  return parsed;
};

export const jestConfigPath = (run: MutationRun): string => `${MUTATION_WORK_DIRECTORY}/${run.name}.jest.config.js`;
export const strykerConfigPath = (run: MutationRun): string => `${MUTATION_WORK_DIRECTORY}/${run.name}.stryker.mjs`;
export const reportPath = (run: MutationRun): string => `${MUTATION_REPORT_DIRECTORY}/${run.name}.json`;

export const jestConfig = (tests: readonly string[]): string =>
  [
    "const { join } = require('node:path');",
    "const { jest: base } = require('../package.json');",
    '',
    "const rootDir = join(__dirname, '..');",
    '',
    'module.exports = {',
    '  ...base,',
    '  rootDir,',
    "  testEnvironment: base.testEnvironment.replace('<rootDir>', rootDir),",
    `  testMatch: ${JSON.stringify(tests.map((test) => `<rootDir>/${test}`))},`,
    `  testTimeout: ${INSTRUMENTED_TEST_TIMEOUT_MS},`,
    '};',
    '',
  ].join('\n');

export const strykerRunOptions = (run: MutationRun, concurrency: number): Record<string, unknown> => ({
  mutate: [...run.mutate],
  concurrency,
  jest: { projectType: 'custom', configFile: jestConfigPath(run), enableFindRelatedTests: false },
  jsonReporter: { fileName: reportPath(run) },
  htmlReporter: { fileName: `${MUTATION_REPORT_DIRECTORY}/${run.name}.html` },
  incremental: false,
});

export const strykerConfig = (run: MutationRun, concurrency: number): string =>
  [
    "import base from '../stryker.config.mjs';",
    '',
    `export default { ...base, ...${JSON.stringify(strykerRunOptions(run, concurrency))} };`,
    '',
  ].join('\n');
