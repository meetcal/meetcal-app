import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CHECK_SUITES, checkSteps, LOCAL_GATE_TEST_TIMEOUT_MS, planChecks, SUITE_INPUTS, type CheckPlan } from './plan';
import { itemAt } from '@/test-support/checked-access';

const suites = (paths: string[]) => planChecks(paths).suites;
const names = (plan: CheckPlan) => checkSteps(plan).map((step) => step.name);

describe('planChecks', () => {
  it('runs everything when asked, or when the change scope is unknown', () => {
    expect(planChecks(['src/app/index.tsx'], true).suites).toEqual(['app', 'wire', 'web', 'cli']);
    expect(planChecks(null).suites).toEqual(['app', 'wire', 'web', 'cli']);
    expect(planChecks([]).suites).toEqual(['app', 'wire', 'web', 'cli']);
  });

  it('runs only the comment, doc reference and Convex caller checks for documentation, CI workflows, skills or device flows', () => {
    const plan = planChecks([
      'README.md',
      'docs/testing.md',
      'web/AGENTS.md',
      '.github/workflows/ci.yml',
      '.claude/skills/grilling/SKILL.md',
      '.codex/skills/review-code-performance-tests/agents/openai.yaml',
      '.maestro/00-main-tabs.yaml',
      '.gitignore',
    ]);
    expect(plan.suites).toEqual([]);
    expect(checkSteps(plan).map((step) => step.name)).toEqual(['Comments', 'Doc references', 'Convex callers']);
  });

  it('checks what the docs name for documentation alone: a doc cannot name code that is gone, nor drop the only mention of a function', () => {
    const plan = planChecks(['README.md', 'docs/testing.md']);
    expect(checkSteps(plan)).toEqual([
      { name: 'Doc references', command: ['bun', 'scripts/check/doc-refs.ts'] },
      { name: 'Convex callers', command: ['bun', 'scripts/check/convex-callers.ts'] },
    ]);
  });

  it('checks the doc references for every change, since renaming code can leave a doc naming it', () => {
    for (const paths of [['src/utils/time.ts'], ['web/src/main.rs'], ['cli/Cargo.lock'], ['docs/backend.md']]) {
      expect(names(planChecks(paths))).toContain('Doc references');
    }
  });

  it('audits the dependencies of each manifest that changes', () => {
    expect(planChecks(['bun.lock']).audits).toEqual(['js']);
    expect(planChecks(['web/Cargo.lock', 'cli/Cargo.toml', 'crates/meetcal-wire/Cargo.lock']).audits).toEqual(['wire', 'web', 'cli']);
    expect(planChecks(['web/package-lock.json']).audits).toEqual(['web-js']);
    expect(planChecks(['src/utils/time.ts']).audits).toEqual([]);
    const audit = checkSteps(planChecks(['package.json'])).find((step) => step.name === 'JS dependency audit');
    expect(audit?.command).toEqual(expect.arrayContaining(['bun', 'audit', '--audit-level=high', '--ignore', 'GHSA-37g9-w4hg-h9qr']));
  });

  it('runs the app suite for app, backend and shared config changes', () => {
    for (const path of [
      'src/lib/api/meetcal-api.ts',
      'convex-tests/views.property.test.ts',
      'widget/build.gradle',
      'plugins/ios-app-intents/MeetCalAPI.swift',
      'package.json',
      'bun.lock',
      'app.config.js',
      'fingerprint.config.js',
      'jest.setup.js',
      'oxlint.config.ts',
      'lint-casts.cjs',
      'comment-policy.cjs',
      'knip.json',
      'knip.production.ts',
      'scripts/usamw-results.ts',
      '.codex/skills/review-code-performance-tests/scripts/report-coverage-gaps.ts',
      '.codex/skills/merge-and-deploy/scripts/function-spec-diff.ts',
    ]) {
      expect(suites([path])).toEqual(['app']);
    }
  });

  it('runs only the website or CLI suite for their folders', () => {
    expect(suites(['web/src/utils/api/mod.rs'])).toEqual(['web']);
    expect(suites(['cli/src/commands/meets.rs'])).toEqual(['cli']);
    expect(suites(['web/src/main.rs', 'cli/Cargo.toml', 'src/utils/time.ts'])).toEqual(['app', 'web', 'cli']);
    expect(suites(['jest/fast-check-config.js'])).toEqual(['app', 'wire', 'web', 'cli']);
  });

  it('runs the shared crate, the website and the CLI when the crate both build on changes', () => {
    for (const path of ['crates/meetcal-wire/src/envelope.rs', 'crates/meetcal-wire/Cargo.toml', 'crates/meetcal-wire/Cargo.lock']) {
      expect(suites([path])).toEqual(['wire', 'web', 'cli']);
    }
  });

  it('names each Markdown input by its exact path, since documentation is skipped unless the table lists the file', () => {
    const markdownGlobs = CHECK_SUITES.flatMap((suite) => SUITE_INPUTS[suite]).filter((input) => /\.md$/i.test(input) && /[*?{[]/.test(input));
    expect(markdownGlobs).toEqual([]);
  });

  it('runs every suite whose tests read a file, wherever the file lives', () => {
    expect(suites(['convex/meets.ts'])).toEqual(['app', 'wire', 'web', 'cli']);
    expect(suites(['src/lib/meet-submission.ts'])).toEqual(['app', 'web']);
    expect(suites(['web/src/utils/api/catalog.rs'])).toEqual(['app', 'web']);
    expect(suites(['cli/src/utils/access.rs'])).toEqual(['app', 'cli']);
    expect(suites(['fixtures/weight-classes.json'])).toEqual(['app', 'wire']);
    expect(suites(['fixtures/performances.json'])).toEqual(['app', 'cli']);
    expect(suites(['web/vercel.json'])).toEqual(['app', 'web']);
    expect(suites(['cli/README.md'])).toEqual(['web', 'cli']);
    expect(suites(['cli/AGENTS.md'])).toEqual([]);
  });

  it('runs every suite for a wire fixture, which all of them read', () => {
    const plan = planChecks(['fixtures/wire/results.wrapped.json']);
    expect(plan.suites).toEqual(['app', 'wire', 'web', 'cli']);
    expect(plan.reason).toBe('Branch diff and local changes');
    expect(suites(['fixtures/wire/meets.list.json', 'docs/backend.md'])).toEqual(['app', 'wire', 'web', 'cli']);
  });

  it('runs everything when the gate or its toolchain changes', () => {
    for (const path of ['scripts/check.ts', 'scripts/check-lock.ts', 'scripts/check/plan.ts', 'scripts/gate.ts', 'scripts/gate/merge.ts', 'mise.toml', '.agents/setup', '.agents/resume', 'scripts/cloud-setup.sh']) {
      expect(planChecks([path]).suites).toEqual(['app', 'wire', 'web', 'cli']);
    }
  });

  it('runs everything for an input it cannot classify', () => {
    const plan = planChecks(['src/app/index.tsx', 'new-tool.config.ts']);
    expect(plan.suites).toEqual(['app', 'wire', 'web', 'cli']);
    expect(plan.reason).toContain('new-tool.config.ts');
  });

  it("classifies every file in the repository without falling back to 'everything'", () => {
    const root = join(__dirname, '..', '..');
    const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    const gate = /^(?:scripts\/(?:check|check-lock|gate)\.ts|scripts\/(?:check|gate)\/|mise\.toml)/;
    const unclassified = tracked.filter((path) => !gate.test(path) && planChecks([path]).reason.startsWith('Unclassified'));
    expect(unclassified).toEqual([]);
  });
});

describe('checkSteps', () => {
  it('runs the app gate in its documented order', () => {
    expect(names({ suites: ['app'], audits: [], comments: true, reason: '' })).toEqual([
      'JavaScript install',
      'Comments',
      'Doc references',
      'Convex callers',
      'App lint',
      'App typecheck',
      'Convex API types',
      'Convex typecheck',
      'Unused exports',
      'Twin functions',
      'Chaos coverage',
      'App tests and coverage',
      'Convex simulation',
      'Golden scraper snapshots',
      'Coverage gaps',
      'iOS bundle budget',
      'Duplicate code',
    ]);
  });

  it('gives app tests a longer default timeout on the shared machine than CI gives them', () => {
    const tests = checkSteps({ suites: ['app'], audits: [], comments: false, reason: '' }).find((step) => step.name === 'App tests and coverage');
    expect(tests?.command).toEqual(['bun', 'run', 'test:coverage', '--testTimeout=20000']);
  });

  it("gives mise's local Jest tasks the same timeout as the gate", () => {
    const miseTasks = readFileSync(join(__dirname, '..', '..', 'mise.toml'), 'utf8');
    const jestRuns = miseTasks.split('\n').filter((line) => /^run = .*bun run test:(ci|coverage)/.test(line));
    expect(jestRuns).toHaveLength(2);
    for (const run of jestRuns) expect(run).toContain(`--testTimeout=${LOCAL_GATE_TEST_TIMEOUT_MS}`);
  });

  it("runs the shared crate's, the website's and the CLI's checks in their own folders, as the nightly does", () => {
    const steps = checkSteps({ suites: ['wire', 'web', 'cli'], audits: [], comments: false, reason: '' });
    expect(steps.map((step) => [step.name, step.cwd])).toEqual([
      ['JavaScript install', undefined],
      ['Browser test install', 'web'],
      ['Doc references', undefined],
      ['Convex callers', undefined],
      ['Shared crate format', 'crates/meetcal-wire'],
      ['Shared crate clippy', 'crates/meetcal-wire'],
      ['Shared crate tests', 'crates/meetcal-wire'],
      ['Website format', 'web'],
      ['Website clippy', 'web'],
      ['Website tests', 'web'],
      ['Bash syntax of scripts/vercel-build.sh', 'web'],
      ['Bash syntax of scripts/generate-bootstrap.sh', 'web'],
      ['Website deploy scripts', 'web'],
      ['Website release build', 'web'],
      ['Browser test types', 'web'],
      ['Website configuration', 'web'],
      ['Browser tests', 'web'],
      ['CLI changelog', undefined],
      ['CLI format', 'cli'],
      ['CLI clippy', 'cli'],
      ['CLI tests', 'cli'],
      ['CLI release build', 'cli'],
      ['CLI release size', 'cli'],
      ['Duplicate code', undefined],
    ]);
    expect(itemAt(steps, 5).command).toEqual(['mise', 'exec', '--', 'cargo', 'clippy', '--all-targets', '--locked', '--', '-D', 'warnings']);
    expect(itemAt(steps, 17).command).toEqual(['bun', 'scripts/check-cli-changelog.ts', 'branch']);
  });

  it('checks duplicated code whenever any suite runs, whichever surface changed', () => {
    for (const suite of CHECK_SUITES) {
      const step = checkSteps({ suites: [suite], audits: [], comments: false, reason: '' }).at(-1);
      expect(step).toEqual({ name: 'Duplicate code', command: ['bun', 'scripts/check/duplicates.ts'] });
    }
  });
});
