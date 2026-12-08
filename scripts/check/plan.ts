export const CHECK_SUITES = ['app', 'web', 'cli'] as const;
export type Suite = (typeof CHECK_SUITES)[number];

export const AUDITS = ['js', 'web', 'cli'] as const;
export type Audit = (typeof AUDITS)[number];

export type CheckPlan = { suites: Suite[]; audits: Audit[]; comments: boolean; reason: string };
export type CheckStep = { name: string; command: string[]; cwd?: string };

const allChecks = (reason: string): CheckPlan => ({ suites: [...CHECK_SUITES], audits: [...AUDITS], comments: true, reason });

const GATE_FILES = /^(?:scripts\/check(?:-lock)?\.ts|scripts\/check\/.*|mise\.toml)$/;

const APP_ROOTS = /^(?:src|convex|convex-tests|widget|plugins|assets|targets|jest|patches|scripts|metro)\//;
const APP_FILES =
  /^(?:package\.json|bun\.lock|bunfig\.toml|tsconfig\.json|babel\.config\.js|metro\.config\.js|app\.config\.js|fingerprint\.config\.js|eas\.json|\.easignore|\.env\.example|jest\.setup\.js|oxlint\.config\.ts|knip\.json|stryker\.config\.mjs|comment-policy\.(?:cjs|d\.cts)|lint-[a-z-]+\.(?:cjs|d\.cts)|\.prettierrc\.js|\.codex\/skills\/[^/]+\/scripts\/.*)$/;

const UNCHECKED_BY_SUITES = /^(?:\.gitignore|\.prettierignore|\.maestro\/.*|\.github\/.*|\.codex\/.*|\.claude\/.*|docs\/.*)$/;

const WIRE_FIXTURES = /^fixtures\/wire\//;

const WEBSITE_TESTS_COMPILE_THE_CLI_FUZZ_CONFIG = 'cli/src/fuzz_config.rs';

const SEED_POLICY_THE_RUST_TESTS_READ = 'jest/fast-check-config.js';

const AUDITED_MANIFESTS: Readonly<Record<Audit, RegExp>> = {
  js: /^(?:package\.json|bun\.lock)$/,
  web: /^web\/Cargo\.(?:toml|lock)$/,
  cli: /^cli\/Cargo\.(?:toml|lock)$/,
};

const isDocumentation = (path: string) => /\.md$/i.test(path);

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
    if (WIRE_FIXTURES.test(path)) {
      for (const suite of CHECK_SUITES) suites.add(suite);
      continue;
    }
    if (path === WEBSITE_TESTS_COMPILE_THE_CLI_FUZZ_CONFIG) suites.add('web');
    if (path === SEED_POLICY_THE_RUST_TESTS_READ) {
      suites.add('web');
      suites.add('cli');
    }
    if (path.startsWith('web/')) suites.add('web');
    else if (path.startsWith('cli/')) suites.add('cli');
    else if (APP_ROOTS.test(path) || APP_FILES.test(path)) suites.add('app');
    else if (UNCHECKED_BY_SUITES.test(path)) continue;
    else return allChecks(`Unclassified input: ${path}`);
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

const CARGO = ['mise', 'exec', '--', 'cargo'];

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
export const JS_AUDIT_EXCEPTIONS = [...XMLDOM_IN_EXPO_PLIST_CONFIG_PLUGINS, ...WS_PINNED_EXACTLY_BY_CONVEX_AND_VIEM];

const AUDIT_STEPS: Readonly<Record<Audit, CheckStep>> = {
  js: {
    name: 'JS dependency audit',
    command: ['bun', 'audit', '--audit-level=high', ...JS_AUDIT_EXCEPTIONS.flatMap((advisory) => ['--ignore', advisory])],
  },
  web: { name: 'Website dependency audit', command: [...CARGO, 'audit'], cwd: 'web' },
  cli: { name: 'CLI dependency audit', command: [...CARGO, 'audit'], cwd: 'cli' },
};

export const COMMENTS_STEP: CheckStep = { name: 'Comments', command: ['bun', 'scripts/comments/run-comment-check.ts'] };

const DOC_REFERENCES_STEP: CheckStep = { name: 'Doc references', command: ['bun', 'scripts/check/doc-refs.ts'] };
export const CONVEX_API_TYPES_STEP: CheckStep = { name: 'Convex API types', command: ['bun', 'scripts/convex-api-types.ts'] };

export const APP_LINT_STEP: CheckStep = { name: 'App lint', command: ['bun', 'run', 'lint'] };

const appSteps = (): CheckStep[] => [
  APP_LINT_STEP,
  { name: 'App typecheck', command: ['bun', 'run', 'typecheck'] },
  CONVEX_API_TYPES_STEP,
  { name: 'Convex typecheck', command: ['bun', 'run', 'typecheck:convex'] },
  { name: 'Unused exports', command: ['bun', 'run', 'test:exports'] },
  { name: 'Chaos coverage', command: ['bun', 'scripts/chaos-coverage.ts'] },
  { name: 'App tests and coverage', command: ['bun', 'run', 'test:coverage', `--testTimeout=${LOCAL_GATE_TEST_TIMEOUT_MS}`] },
  { name: 'Convex simulation', command: ['bun', 'run', 'test:simulation'] },
  { name: 'Coverage gaps', command: ['bun', COVERAGE_GAPS] },
];

const DUPLICATE_CODE_SURFACES = ['src', 'convex', 'web/src', 'cli/src'];
const DUPLICATE_CODE_IGNORED = ['**/*.test.ts', '**/*.test.tsx', '**/test-support/**', '**/tests/**', 'convex/_generated/**'];
const DUPLICATE_CODE_MAX_PERCENT = 1;

const DUPLICATE_CODE_STEP: CheckStep = {
  name: 'Duplicate code',
  command: [
    'bunx',
    'jscpd@5.4.2',
    '--min-tokens',
    '70',
    '--reporters',
    'console',
    '--threshold',
    String(DUPLICATE_CODE_MAX_PERCENT),
    '--ignore',
    DUPLICATE_CODE_IGNORED.join(','),
    ...DUPLICATE_CODE_SURFACES,
  ],
};

const CLI_CHANGELOG_STEP: CheckStep = { name: 'CLI changelog', command: ['bun', 'scripts/check-cli-changelog.ts', 'branch'] };

export function checkSteps(plan: CheckPlan): CheckStep[] {
  const steps: CheckStep[] = [];
  if (plan.comments) steps.push(COMMENTS_STEP);
  steps.push(DOC_REFERENCES_STEP);
  for (const audit of plan.audits) steps.push(AUDIT_STEPS[audit]);
  if (plan.suites.includes('app')) steps.push(...appSteps());
  if (plan.suites.includes('web')) steps.push(...cargoSteps('Website', 'web'));
  if (plan.suites.includes('cli')) steps.push(CLI_CHANGELOG_STEP, ...cargoSteps('CLI', 'cli'));
  if (plan.suites.length > 0) steps.push(DUPLICATE_CODE_STEP);
  return steps;
}
