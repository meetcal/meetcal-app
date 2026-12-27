import { spawn } from 'node:child_process';

import { stationCommand } from './agent-station';
import { exitStatusOf, NOT_STARTED_EXIT_CODE, SIGNAL_EXIT_CODES } from './exit-status';
import type { CheckStep } from './plan';

export const MACHINE_BUSY_EXIT_CODE = 75;

export type StepResult = { step: CheckStep; status: number; seconds: number };

function runStep(command: string[], cwd: string | undefined): Promise<number> {
  const [program, ...args] = stationCommand(command);
  if (program === undefined) {
    console.error('[check] a step has no command');
    return Promise.resolve(NOT_STARTED_EXIT_CODE);
  }
  const child = spawn(program, args, { cwd, stdio: 'inherit' });
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  return new Promise<number>((resolve) => {
    child.on('error', (error) => {
      console.error(`[check] could not start ${program}: ${error.message}`);
      resolve(NOT_STARTED_EXIT_CODE);
    });
    child.on('exit', (code, signal) => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      resolve(exitStatusOf(code, signal));
    });
  });
}

const endsTheRun = (status: number) => status === MACHINE_BUSY_EXIT_CODE || status === SIGNAL_EXIT_CODES.SIGINT || status === SIGNAL_EXIT_CODES.SIGTERM;

export async function runSteps(steps: readonly CheckStep[]): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for (const step of steps) {
    if (results.some(({ step: { name }, status }) => name === step.reads && status !== 0)) {
      console.error(`[check] Not run: ${step.name}, because ${step.reads} failed`);
      continue;
    }
    console.log(`[check] ${step.name}`);
    const started = performance.now();
    const status = await runStep(step.command, step.cwd);
    results.push({ step, status, seconds: Math.round((performance.now() - started) / 1000) });
    if (step.installs && status !== 0) console.error(`[check] Stopped: ${step.name} failed, so the other checks would read the wrong packages`);
    if (endsTheRun(status) || (step.installs && status !== 0)) break;
  }
  return results;
}
