import { readFileSync } from 'node:fs';
import { checkSteps, planChecks } from '../check/plan';
import {
  HOOK_GATE_STEPS,
  hookGateSteps,
  lintedPaths,
  meetcalHookBlock,
  parseLintScript,
  pushIncludesCommit,
  stagedConvexApiSteps,
  stagedLintSteps,
  withMeetcalHook,
} from './git-hooks';

const ENTIRE_PRE_PUSH = '#!/bin/sh\n# Entire CLI hooks\nif command -v entire >/dev/null 2>&1; then entire hooks git pre-push "$1"; else :; fi\n';

const packageLintScript = () => {
  const parsed: unknown = JSON.parse(readFileSync('package.json', 'utf8'));
  const scripts = typeof parsed === 'object' && parsed !== null && 'scripts' in parsed ? parsed.scripts : null;
  return typeof scripts === 'object' && scripts !== null && 'lint' in scripts ? String(scripts.lint) : '';
};

describe('the hook steps', () => {
  it('names only steps the gate itself runs, so a hook fails exactly where mise run check would', () => {
    const everyStep = new Set(checkSteps(planChecks(null)).map((step) => step.name));
    for (const names of Object.values(HOOK_GATE_STEPS)) for (const name of names) expect(everyStep).toContain(name);
  });

  it('runs the comment and doc reference checks before a commit and the type checks before a push', () => {
    const steps = checkSteps(planChecks(['src/utils/time.ts']));
    expect(hookGateSteps('pre-commit', steps).map((step) => step.name)).toEqual(['Comments', 'Doc references']);
    expect(hookGateSteps('pre-push', steps).map((step) => step.name)).toEqual([
      'Comments',
      'Doc references',
      'App lint',
      'App typecheck',
      'Convex API types',
      'Convex typecheck',
      'Unused exports',
      'Twin functions',
      'Convex Effect modules',
      'Chaos coverage',
    ]);
  });

  it('checks the doc references before committing documentation alone', () => {
    const steps = checkSteps(planChecks(['docs/testing.md']));
    expect(hookGateSteps('pre-commit', steps).map((step) => step.name)).toEqual(['Doc references']);
  });
});

describe('the staged lint', () => {
  it('reads the lint script as its environment, targets and flags', () => {
    const script = parseLintScript(packageLintScript());
    expect(script.env).toEqual({ NODE_OPTIONS: '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON' });
    expect(script.targets).toContain('src');
    expect(script.flags).toEqual(expect.arrayContaining(['--type-aware', '--max-warnings=0']));
  });

  it('lints only staged JavaScript and TypeScript the lint script covers', () => {
    expect(lintedPaths(['src/a.ts', 'web/src/main.rs', 'docs/x.md', 'web/e2e/a.spec.ts', 'oxlint.config.ts'], ['src', 'oxlint.config.ts'])).toEqual([
      'src/a.ts',
      'oxlint.config.ts',
    ]);
    expect(stagedLintSteps(['docs/x.md'], packageLintScript())).toEqual([]);
    const [step] = stagedLintSteps(['src/a.ts'], packageLintScript());
    expect(step?.command.slice(-2)).toEqual(['--no-error-on-unmatched-pattern', 'src/a.ts']);
  });
});

describe('installing a hook', () => {
  it('runs MeetCal before Entire and keeps Entire', () => {
    const hook = withMeetcalHook(ENTIRE_PRE_PUSH, 'pre-push');
    expect(hook.startsWith(`#!/bin/sh\n${meetcalHookBlock('pre-push')}\n# Entire CLI hooks`)).toBe(true);
    expect(hook).toContain('entire hooks git pre-push');
  });

  it('is idempotent and writes a fresh hook when none exists', () => {
    const once = withMeetcalHook(ENTIRE_PRE_PUSH, 'pre-push');
    expect(withMeetcalHook(once, 'pre-push')).toBe(once);
    expect(withMeetcalHook(null, 'pre-commit')).toBe(`#!/bin/sh\n${meetcalHookBlock('pre-commit')}\n`);
  });

  it('hands the pushed refs back to the hooks after it', () => {
    expect(meetcalHookBlock('pre-push')).toContain('exec < "$meetcal_pushed_refs"');
    expect(meetcalHookBlock('pre-commit')).not.toContain('meetcal_pushed_refs');
  });
});

describe('pushIncludesCommit', () => {
  it('checks a push only when it sends the checked-out commit', () => {
    const head = 'a'.repeat(40);
    expect(pushIncludesCommit(`refs/heads/x ${head} refs/heads/x ${'b'.repeat(40)}\n`, head)).toBe(true);
    expect(pushIncludesCommit(`refs/heads/y ${'c'.repeat(40)} refs/heads/y ${'b'.repeat(40)}\n`, head)).toBe(false);
    expect(pushIncludesCommit(`(delete) ${'0'.repeat(40)} refs/heads/x ${head}\n`, head)).toBe(false);
  });
});

describe('the staged Convex API types', () => {
  it('rewrites and stages the generated module list when a commit touches a Convex source', () => {
    expect(stagedConvexApiSteps(['src/a.ts', 'convex/_generated/api.d.ts'])).toEqual([]);
    const [step] = stagedConvexApiSteps(['convex/lib/sortKeys.ts']);
    expect(step?.command).toEqual(['bun', 'scripts/convex-api-types.ts', '--write', '--stage']);
  });
});
