import { stationCommand } from '../check/agent-station';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { changedPaths, headCommit, stagedPaths } from '../check/change-scope';
import { checkSteps, planChecks, type CheckStep } from '../check/plan';
import { hookGateSteps, isGitHookStage, pushIncludesCommit, stagedConvexApiSteps, stagedLintSteps, type GitHookStage } from './git-hooks';

const ROOT = join(__dirname, '..', '..');

const secondsSince = (startMs: number) => ((performance.now() - startMs) / 1000).toFixed(1);

const lintScript = (): string => {
  const parsed: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const scripts = typeof parsed === 'object' && parsed !== null && 'scripts' in parsed ? parsed.scripts : null;
  const lint = typeof scripts === 'object' && scripts !== null && 'lint' in scripts ? scripts.lint : null;
  if (typeof lint !== 'string') throw new Error('package.json has no lint script');
  return lint;
};

const hookSteps = (stage: GitHookStage): CheckStep[] | null => {
  const paths = stage === 'pre-commit' ? stagedPaths() : changedPaths();
  if (paths === null) return null;
  const gateSteps = hookGateSteps(stage, checkSteps(planChecks(paths)));
  if (stage === 'pre-push') return gateSteps;
  const present = paths.filter((path) => existsSync(join(ROOT, path)));
  return [...stagedConvexApiSteps(paths), ...stagedLintSteps(present, lintScript()), ...gateSteps];
};

const runStep = (step: CheckStep): number | string => {
  const [program, ...args] = stationCommand(step.command);
  if (program === undefined) return 'the step has no command';
  const result = spawnSync(program, args, { cwd: step.cwd ? join(ROOT, step.cwd) : ROOT, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.error) return `${program} could not start: ${result.error.message}`;
  return result.status ?? 1;
};

const runHook = (stage: GitHookStage): number => {
  if (stage === 'pre-push' && !pushIncludesCommit(readFileSync(0, 'utf8'), headCommit())) {
    console.error(`[${stage}] MeetCal checks skipped: this push does not send the checked-out commit`);
    return 0;
  }
  const steps = hookSteps(stage);
  if (steps === null) {
    console.error(`[${stage}] MeetCal checks skipped: the change scope against origin/master is unavailable`);
    return 0;
  }
  const failures: string[] = [];
  const started = performance.now();
  for (const step of steps) {
    console.error(`[${stage}] ${step.name}`);
    const outcome = runStep(step);
    if (outcome === 75) {
      console.error(`[${stage}] ${step.name} returned 75. Check available machine capacity before retrying.`);
      return outcome;
    }
    if (typeof outcome === 'string') failures.push(`${step.name} (${outcome})`);
    else if (outcome !== 0) failures.push(step.name);
  }
  const seconds = secondsSince(started);
  if (failures.length > 0) {
    console.error(`[${stage}] Failed: ${failures.join(', ')} (${seconds}s). Fix them and try again; mise run check runs the same checks.`);
    return 1;
  }
  console.error(`[${stage}] Passed ${steps.length} checks in ${seconds}s`);
  return 0;
};

const stage = process.argv[2];
if (!isGitHookStage(stage) || process.argv.length !== 3) throw new Error('Usage: bun scripts/hooks/run-git-hook.ts pre-commit|pre-push');
process.exitCode = runHook(stage);
