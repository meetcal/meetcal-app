export const CHECK_SUITES = ['app', 'wire', 'web', 'cli'] as const;
export type Suite = (typeof CHECK_SUITES)[number];

const AUDITS = ['js', 'wire', 'web', 'web-js', 'cli'] as const;
export type Audit = (typeof AUDITS)[number];

export type CheckPlan = { suites: Suite[]; audits: Audit[]; comments: boolean; reason: string };
export type CheckStep = { name: string; command: string[]; cwd?: string; reads?: string; installs?: true };

const allChecks = (reason: string): CheckPlan => ({ suites: [...CHECK_SUITES], audits: [...AUDITS], comments: true, reason });

const GATE_FILES = /^(?:scripts\/(?:check|check-lock|gate)\.ts|scripts\/(?:check|gate)\/.*|mise\.toml|\.agents\/(?:setup|resume)|scripts\/cloud-setup\.sh)$/;

export const APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI = [
  'web/src/utils/api/catalog.rs',
  'web/src/utils/api/meet_submissions.rs',
  'web/src/utils/api/pass.rs',
  'web/src/pages/comp_data/ranking_divisions.json',
  'web/vercel.json',
  'cli/src/utils/access.rs',
  'cli/tests/fixtures/scores.json',
];

const THE_CLI_CHANGELOG_CHECK = ['scripts/check-cli-changelog.ts', 'scripts/check/cli-changelog.ts', 'scripts/check/repository-files.ts'];

const THE_SHARED_CRATE = 'crates/**';

const RUST_TESTS_READ_FROM_THE_APP = ['convex/**', 'fixtures/wire/**', 'jest/fast-check-config.js'];

export const SUITE_INPUTS: Readonly<Record<Suite, readonly string[]>> = {
  app: [
    ...['src', 'convex', 'convex-tests', 'widget', 'plugins', 'assets', 'targets', 'jest', 'patches', 'scripts', 'metro'].map((root) => `${root}/**`),
    'fixtures/wire/**',
    'fixtures/atlas-links.json',
    'fixtures/title-case.json',
    'fixtures/weight-classes.json',
    'fixtures/performances.json',
    'package.json',
    'bun.lock',
    'bunfig.toml',
    'tsconfig.json',
    'babel.config.js',
    'metro.config.js',
    'app.config.js',
    'fingerprint.config.js',
    'eas.json',
    '.easignore',
    '.env.example',
    'jest.setup.js',
    'oxlint.config.ts',
    'knip.json',
    'knip.production.ts',
    'stryker.config.mjs',
    'comment-policy.cjs',
    'comment-policy.d.cts',
    'lint-*.cjs',
    'lint-*.d.cts',
    '.prettierrc.js',
    '.codex/skills/*/scripts/**',
    ...APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI,
  ],
  wire: [THE_SHARED_CRATE, ...RUST_TESTS_READ_FROM_THE_APP, 'fixtures/weight-classes.json'],
  web: ['web/**', THE_SHARED_CRATE, ...RUST_TESTS_READ_FROM_THE_APP, 'fixtures/atlas-links.json', 'fixtures/title-case.json', 'src/lib/meet-submission.ts', 'cli/README.md', 'cli/src/title_case.rs'],
  cli: ['cli/**', THE_SHARED_CRATE, 'fixtures/title-case.json', 'fixtures/performances.json', ...RUST_TESTS_READ_FROM_THE_APP, ...THE_CLI_CHANGELOG_CHECK],
};

export const escapeGlobLiteral = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

const globPattern = (glob: string) => new RegExp(`^${glob.split('**').map((part) => part.split('*').map(escapeGlobLiteral).join('[^/]*')).join('.*')}$`);

export const matchesGlob = (path: string, glob: string) => globPattern(glob).test(path);

const SUITE_PATTERNS = CHECK_SUITES.map((suite) => ({ suite, patterns: SUITE_INPUTS[suite].map(globPattern) }));

const suitesReading = (path: string) => SUITE_PATTERNS.filter(({ patterns }) => patterns.some((pattern) => pattern.test(path))).map(({ suite }) => suite);

const UNCHECKED_BY_SUITES = /^(?:\.gitignore|\.prettierignore|\.maestro\/.*|\.github\/.*|\.codex\/.*|\.claude\/.*|docs\/.*)$/;

const AUDITED_MANIFESTS: Readonly<Record<Audit, RegExp>> = {
  js: /^(?:package\.json|bun\.lock)$/,
  wire: /^crates\/meetcal-wire\/Cargo\.(?:toml|lock)$/,
  web: /^web\/Cargo\.(?:toml|lock)$/,
  'web-js': /^web\/package(?:-lock)?\.json$/,
  cli: /^cli\/Cargo\.(?:toml|lock)$/,
};

const isDocumentation = (path: string) => /\.md$/i.test(path) && !CHECK_SUITES.some((suite) => SUITE_INPUTS[suite].includes(path));

export function planChecks(paths: readonly string[] | null, all = false): CheckPlan {
  if (all) return allChecks('Explicit full run');
  if (paths === null || paths.length === 0) return allChecks('No reliable change scope; run everything');
  const suites = new Set<Suite>();
  const audits = new Set<Audit>();
  let comments = false;
  for (const path of paths) {
    if (isDocumentation(path)) continue;
    comments = true;
    if (GATE_FILES.test(path)) return allChecks(`The gate or its toolchain changed: ${path}`);
    for (const audit of AUDITS) if (AUDITED_MANIFESTS[audit].test(path)) audits.add(audit);
    const reading = suitesReading(path);
    if (reading.length === 0 && !UNCHECKED_BY_SUITES.test(path)) return allChecks(`Unclassified input: ${path}`);
    for (const suite of reading) suites.add(suite);
  }
  return {
    suites: CHECK_SUITES.filter((suite) => suites.has(suite)),
    audits: AUDITS.filter((audit) => audits.has(audit)),
    comments,
    reason: 'Branch diff and local changes',
  };
}

export const LOCAL_GATE_TEST_TIMEOUT_MS = 20_000;

const COVERAGE_GAPS = '.codex/skills/review-code-performance-tests/scripts/report-coverage-gaps.ts';

const MISE_EXEC = ['mise', 'exec', '--'];
const CARGO = [...MISE_EXEC, 'cargo'];

const cargoSteps = (label: string, cwd: string): CheckStep[] => [
  { name: `${label} format`, command: [...CARGO, 'fmt', '--all', '--', '--check'], cwd },
  { name: `${label} clippy`, command: [...CARGO, 'clippy', '--all-targets', '--locked', '--', '-D', 'warnings'], cwd },
  { name: `${label} tests`, command: [...CARGO, 'test', '--locked'], cwd },
];

const XMLDOM_IN_EXPO_PLIST_CONFIG_PLUGINS = [
  'GHSA-27p8-2357-5qqv',
  'GHSA-2v35-w6hq-6mfw',
  'GHSA-4w3w-2rp5-g8jm',
  'GHSA-8344-3jmq-59r6',
  'GHSA-93r5-fhx6-vmg9',
  'GHSA-965w-775f-mr7g',
  'GHSA-c7q8-3ch8-vqpv',
  'GHSA-f6ww-3ggp-fr8h',
  'GHSA-j759-j44w-7fr8',
  'GHSA-w2rr-34g9-rvrj',
  'GHSA-wh4c-j3r5-mjhp',
  'GHSA-x4fp-j954-r2f4',
  'GHSA-x6wf-f3px-wcqx',
];
const WS_PINNED_EXACTLY_BY_CONVEX_AND_VIEM = ['GHSA-37g9-w4hg-h9qr'];
const JS_AUDIT_EXCEPTIONS = [...XMLDOM_IN_EXPO_PLIST_CONFIG_PLUGINS, ...WS_PINNED_EXACTLY_BY_CONVEX_AND_VIEM];

const AUDIT_STEPS: Readonly<Record<Audit, CheckStep>> = {
  js: {
    name: 'JS dependency audit',
    command: ['bun', 'audit', '--audit-level=high', ...JS_AUDIT_EXCEPTIONS.flatMap((advisory) => ['--ignore', advisory])],
  },
  wire: { name: 'Shared crate dependency audit', command: [...CARGO, 'audit', '--deny', 'unsound', '--deny', 'yanked'], cwd: 'crates/meetcal-wire' },
  web: { name: 'Website dependency audit', command: [...CARGO, 'audit'], cwd: 'web' },
  'web-js': { name: 'Website JavaScript audit', command: [...MISE_EXEC, 'npm', 'audit', '--audit-level=high'], cwd: 'web' },
  cli: { name: 'CLI dependency audit', command: [...CARGO, 'audit', '--deny', 'unsound', '--deny', 'yanked'], cwd: 'cli' },
};

export const COMMENTS_STEP: CheckStep = { name: 'Comments', command: ['bun', 'scripts/comments/run-comment-check.ts'] };

export const DOC_REFERENCES_STEP: CheckStep = { name: 'Doc references', command: ['bun', 'scripts/check/doc-refs.ts'] };
export const CONVEX_CALLERS_STEP: CheckStep = { name: 'Convex callers', command: ['bun', 'scripts/check/convex-callers.ts'] };
export const CONVEX_API_TYPES_STEP: CheckStep = { name: 'Convex API types', command: ['bun', 'scripts/convex-api-types.ts'] };

const APP_LINT_STEP: CheckStep = { name: 'App lint', command: ['bun', 'run', 'lint'] };

const APP_INSTALL_STEP: CheckStep = { name: 'JavaScript install', command: ['bun', 'install', '--frozen-lockfile'], installs: true };
const SITE_INSTALL_STEP: CheckStep = { name: 'Browser test install', command: [...MISE_EXEC, 'npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund'], cwd: 'web', installs: true };

const appSteps = (): CheckStep[] => [
  APP_LINT_STEP,
  { name: 'App typecheck', command: ['bun', 'run', 'typecheck'] },
  CONVEX_API_TYPES_STEP,
  { name: 'Convex typecheck', command: ['bun', 'run', 'typecheck:convex'] },
  { name: 'Unused exports', command: ['bun', 'run', 'test:exports'] },
  { name: 'Twin functions', command: ['bun', 'run', 'test:twins'] },
  { name: 'Chaos coverage', command: ['bun', 'scripts/chaos-coverage.ts'] },
  { name: 'App tests and coverage', command: ['bun', 'run', 'test:coverage', `--testTimeout=${LOCAL_GATE_TEST_TIMEOUT_MS}`] },
  { name: 'Convex simulation', command: ['bun', 'run', 'test:simulation'] },
  { name: 'Golden scraper snapshots', command: ['bun', 'run', 'test:scrapers'] },
  { name: 'Coverage gaps', command: ['bun', COVERAGE_GAPS] },
  { name: 'iOS bundle budget', command: ['bun', 'scripts/check-bundle.ts'] },
];

const PLACEHOLDER_SITE_KEYS = ['CLERK_PUBLISHABLE_KEY=pk_test_ci_placeholder', 'POSTHOG_API_KEY=phc_test_placeholder'];

const DEPLOY_SCRIPTS = ['scripts/vercel-build.sh', 'scripts/generate-bootstrap.sh'];
const SITE_BUILD = 'Website release build';
const CLI_BUILD = 'CLI release build';

const siteSteps = (): CheckStep[] => [
  ...DEPLOY_SCRIPTS.map((script) => ({ name: `Bash syntax of ${script}`, command: ['bash', '-n', script], cwd: 'web' })),
  { name: 'Website deploy scripts', command: [...MISE_EXEC, 'shellcheck', ...DEPLOY_SCRIPTS], cwd: 'web' },
  { name: SITE_BUILD, command: ['env', '-u', 'NO_COLOR', ...PLACEHOLDER_SITE_KEYS, ...MISE_EXEC, 'trunk', 'build', '--release', '--locked'], cwd: 'web' },
  { name: 'Browser test types', command: [...MISE_EXEC, 'npm', 'run', 'typecheck'], cwd: 'web' },
  { name: 'Website configuration', command: [...MISE_EXEC, 'npm', 'run', 'test:config'], cwd: 'web', reads: SITE_BUILD },
  { name: 'Browser tests', command: ['env', 'CI=1', ...MISE_EXEC, 'npm', 'run', 'test:e2e', '--', '--workers=50%'], cwd: 'web', reads: SITE_BUILD },
];

const cliReleaseSteps = (): CheckStep[] => [
  { name: CLI_BUILD, command: [...CARGO, 'build', '--release', '--locked'], cwd: 'cli' },
  { name: 'CLI release size', command: ['bash', 'scripts/check-size.sh', 'target/release/meetcal'], cwd: 'cli', reads: CLI_BUILD },
];

export const DUPLICATE_CODE_STEP: CheckStep = { name: 'Duplicate code', command: ['bun', 'scripts/check/duplicates.ts'] };

export const CLI_CHANGELOG_STEP: CheckStep = { name: 'CLI changelog', command: ['bun', 'scripts/check-cli-changelog.ts', 'branch'] };

export function checkSteps(plan: CheckPlan): CheckStep[] {
  const steps: CheckStep[] = [];
  if (plan.suites.length > 0) steps.push(APP_INSTALL_STEP);
  if (plan.suites.includes('web')) steps.push(SITE_INSTALL_STEP);
  if (plan.comments) steps.push(COMMENTS_STEP);
  steps.push(DOC_REFERENCES_STEP, CONVEX_CALLERS_STEP);
  for (const audit of plan.audits) steps.push(AUDIT_STEPS[audit]);
  if (plan.suites.includes('app')) steps.push(...appSteps());
  if (plan.suites.includes('wire')) steps.push(...cargoSteps('Shared crate', 'crates/meetcal-wire'));
  if (plan.suites.includes('web')) steps.push(...cargoSteps('Website', 'web'), ...siteSteps());
  if (plan.suites.includes('cli')) steps.push(CLI_CHANGELOG_STEP, ...cargoSteps('CLI', 'cli'), ...cliReleaseSteps());
  if (plan.suites.length > 0) steps.push(DUPLICATE_CODE_STEP);
  return steps;
}
