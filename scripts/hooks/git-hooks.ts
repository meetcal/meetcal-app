import { CONVEX_API_TYPES_STEP, type CheckStep } from '../check/plan';

export const GIT_HOOK_STAGES = ['pre-commit', 'pre-push'] as const;
export type GitHookStage = (typeof GIT_HOOK_STAGES)[number];
export const isGitHookStage = (value: string | undefined): value is GitHookStage =>
  GIT_HOOK_STAGES.some((stage) => stage === value);

const PRE_COMMIT_GATE_STEPS = ['Comments', 'Doc references', 'Shared crate format', 'Website format', 'CLI format'];
const PRE_PUSH_ONLY_GATE_STEPS = ['App lint', 'App typecheck', 'Convex API types', 'Convex typecheck', 'Unused exports', 'Twin functions', 'Convex Effect modules', 'Chaos coverage'];

export const HOOK_GATE_STEPS: Readonly<Record<GitHookStage, ReadonlySet<string>>> = {
  'pre-commit': new Set(PRE_COMMIT_GATE_STEPS),
  'pre-push': new Set([...PRE_COMMIT_GATE_STEPS, ...PRE_PUSH_ONLY_GATE_STEPS]),
};

export const hookGateSteps = (stage: GitHookStage, steps: readonly CheckStep[]): CheckStep[] =>
  steps.filter((step) => HOOK_GATE_STEPS[stage].has(step.name));

export type LintScript = { env: Record<string, string>; targets: string[]; flags: string[] };

const ENV_ASSIGNMENT = /^([A-Z_][A-Z0-9_]*)=(.*)$/;

export const parseLintScript = (script: string): LintScript => {
  const tokens = script.trim().split(/\s+/);
  const oxlintAt = tokens.indexOf('oxlint');
  if (oxlintAt < 0) throw new Error(`Lint script does not run oxlint: ${script}`);
  const env: Record<string, string> = {};
  for (const token of tokens.slice(0, oxlintAt)) {
    const assignment = ENV_ASSIGNMENT.exec(token);
    if (!assignment?.[1] || assignment[2] === undefined) throw new Error(`Lint script runs more than oxlint: ${script}`);
    env[assignment[1]] = assignment[2];
  }
  const afterOxlint = tokens.slice(oxlintAt + 1);
  const targets = afterOxlint.filter((token) => !token.startsWith('-'));
  const flags = afterOxlint.filter((token) => token.startsWith('-'));
  if (targets.length === 0) throw new Error(`Lint script names nothing to lint: ${script}`);
  return { env, targets, flags };
};

const LINTED_SOURCE = /\.(?:[cm]?[jt]sx?)$/;

const isInsideTarget = (path: string, target: string) => path === target || path.startsWith(`${target.replace(/\/$/, '')}/`);

export const lintedPaths = (paths: readonly string[], targets: readonly string[]): string[] =>
  paths.filter((path) => LINTED_SOURCE.test(path) && targets.some((target) => isInsideTarget(path, target)));

export const stagedLintSteps = (stagedPaths: readonly string[], lintScript: string): CheckStep[] => {
  const script = parseLintScript(lintScript);
  const files = lintedPaths(stagedPaths, script.targets);
  if (files.length === 0) return [];
  const environment = Object.entries(script.env).map(([name, value]) => `${name}=${value}`);
  return [
    {
      name: 'Staged lint',
      command: ['env', ...environment, 'bun', 'x', 'oxlint', ...script.flags, '--no-error-on-unmatched-pattern', ...files],
    },
  ];
};

const CONVEX_SOURCE = /^convex\/(?!_generated\/)/;

export const stagedConvexApiSteps = (stagedPaths: readonly string[]): CheckStep[] =>
  stagedPaths.some((path) => CONVEX_SOURCE.test(path))
    ? [{ name: 'Convex API types', command: [...CONVEX_API_TYPES_STEP.command, '--write', '--stage'] }]
    : [];

const HOOK_RUNNER_PATH = 'scripts/hooks/run-git-hook.ts';
const BLOCK_START = '# >>> meetcal git hook';
const BLOCK_END = '# <<< meetcal git hook';

const runnerInput = (stage: GitHookStage) => (stage === 'pre-push' ? '"$meetcal_pushed_refs"' : '/dev/null');

export const meetcalHookBlock = (stage: GitHookStage): string =>
  [
    BLOCK_START,
    'meetcal_root="$(git rev-parse --show-toplevel)"',
    `if [ -f "$meetcal_root/${HOOK_RUNNER_PATH}" ]; then`,
    ...(stage === 'pre-push' ? ['  meetcal_pushed_refs="$(mktemp)"', '  cat > "$meetcal_pushed_refs"'] : []),
    '  meetcal_status=0',
    '  if command -v mise >/dev/null 2>&1; then',
    `    (cd "$meetcal_root" && mise exec -- bun ${HOOK_RUNNER_PATH} ${stage} < ${runnerInput(stage)}) || meetcal_status=$?`,
    '  elif command -v bun >/dev/null 2>&1; then',
    `    (cd "$meetcal_root" && bun ${HOOK_RUNNER_PATH} ${stage} < ${runnerInput(stage)}) || meetcal_status=$?`,
    '  else',
    `    echo "[${stage}] MeetCal checks skipped: neither mise nor bun is on PATH" >&2`,
    '  fi',
    ...(stage === 'pre-push' ? ['  exec < "$meetcal_pushed_refs"', '  rm -f "$meetcal_pushed_refs"'] : []),
    '  [ "$meetcal_status" -eq 0 ] || exit "$meetcal_status"',
    'fi',
    BLOCK_END,
  ].join('\n');

const DELETED_REF_SHA = /^0+$/;

export const pushIncludesCommit = (pushedRefs: string, commitSha: string): boolean =>
  pushedRefs.split('\n').some((line) => {
    const localSha = line.trim().split(/\s+/)[1];
    return localSha !== undefined && !DELETED_REF_SHA.test(localSha) && localSha === commitSha;
  });

const SHEBANG = '#!/bin/sh';

const withoutMeetcalBlock = (lines: readonly string[]): string[] => {
  const start = lines.indexOf(BLOCK_START);
  const end = lines.indexOf(BLOCK_END);
  if (start < 0 && end < 0) return [...lines];
  if (start < 0 || end < start) throw new Error('Git hook holds a broken MeetCal block; remove it by hand and run mise run setup again');
  return [...lines.slice(0, start), ...lines.slice(end + 1)];
};

export const withMeetcalHook = (existing: string | null, stage: GitHookStage): string => {
  if (existing === null || existing.trim() === '') return `${SHEBANG}\n${meetcalHookBlock(stage)}\n`;
  const lines = withoutMeetcalBlock(existing.split('\n'));
  const first = lines[0];
  const hasShebang = first?.startsWith('#!') ?? false;
  const head = hasShebang && first !== undefined ? [first] : [SHEBANG];
  const rest = hasShebang ? lines.slice(1) : lines;
  return [...head, meetcalHookBlock(stage), ...rest].join('\n');
};
