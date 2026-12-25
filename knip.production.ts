import type { KnipConfig } from 'knip';

import everything from './knip.json' with { type: 'json' };

const TESTS = '**/*.test.{ts,tsx}';
const TEST_FOLDERS = ['convex-tests/', 'src/test-support/'];

const HOLD_MODULE_STATE_TESTS_RESET = [
  'convex/lib/access.ts',
  'src/data/meets/config.ts',
  'src/hooks/useOTAUpdates.ts',
  'src/lib/api/premium-queries.ts',
  'src/lib/api/revalidated-reads.ts',
  'src/lib/api/server-clock.ts',
  'src/lib/api/transport.ts',
  'src/lib/data-widgets-refresh.ts',
  'src/lib/database/offline-activity.ts',
  'src/lib/database/offline-clears.ts',
  'src/lib/database/schedule-resource.ts',
  'src/lib/premium-intent.ts',
  'src/lib/siri-token.ts',
  'src/utils/calendar.ts',
  'src/utils/notifications.ts',
];
const COMPARED_WITH_ANOTHER_SOURCE_BY_TESTS = ['convex/scrapers/lib/countries.ts', 'src/utils/watchContract.ts', 'src/utils/widgetContract.ts'];
const HOLD_CHECKS_THE_TESTS_RUN = ['scripts/mutation/ratchet.ts', 'scripts/mutation/targets.ts'];
const EXPORTED_FOR_TESTS = [...HOLD_MODULE_STATE_TESTS_RESET, ...COMPARED_WITH_ANOTHER_SOURCE_BY_TESTS, ...HOLD_CHECKS_THE_TESTS_RUN];

const isProductionGlob = (glob: string) => glob !== TESTS && !TEST_FOLDERS.some((folder) => glob.startsWith(folder));

const isGeneratedConvexApi = (path: string) => path.includes('convex/_generated/api');

const config: KnipConfig = {
  entry: [...everything.entry.filter(isProductionGlob), `!${TESTS}`],
  project: [...everything.project.filter(isProductionGlob), `!${TESTS}`, ...TEST_FOLDERS.map((folder) => `!${folder}**`)],
  ignoreExportsUsedInFile: true,
  ignoreIssues: Object.fromEntries(EXPORTED_FOR_TESTS.map((path) => [path, ['exports']])),
  jest: false,
  vitest: false,
  bun: false,
  stryker: false,
  convex: false,
  compilers: { ts: (text: string, path: string) => (isGeneratedConvexApi(path) ? '' : text) },
};

export default config;
