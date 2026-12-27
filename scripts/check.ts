import { stationCommand } from './check/agent-station';
import { spawn } from 'node:child_process';

import { changedPaths } from './check/change-scope';
import { exitStatusOf, NOT_STARTED_EXIT_CODE, SIGNAL_EXIT_CODES } from './check/exit-status';
import { checkSteps, planChecks } from './check/plan';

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

async function main(argv: string[]): Promise<void> {
  if (argv.some((argument) => !['--all', '--plan'].includes(argument))) {
    console.error('Usage: mise run check -- [--all] [--plan]');
    process.exit(2);
  }
  const plan = planChecks(changedPaths(), argv.includes('--all'));
  const steps = checkSteps(plan);
  console.log(`[check] ${plan.reason}; suites: ${plan.suites.join(', ') || 'none'}`);
  if (argv.includes('--plan')) {
    for (const step of steps) {
      console.log(`[check] ${step.name}: ${step.command.join(' ')}${step.cwd ? ` (in ${step.cwd})` : ''}`);
    }
    return;
  }
  const failures: string[] = [];
  for (const step of steps) {
    console.log(`[check] ${step.name}`);
    const status = await runStep(step.command, step.cwd);
    if (status === 75) {
      process.exitCode = status;
      return;
    }
    if (status !== 0) failures.push(`${step.name} (${status})`);
    if (status === SIGNAL_EXIT_CODES.SIGINT || status === SIGNAL_EXIT_CODES.SIGTERM) break;
  }
  if (failures.length > 0) {
    console.error(`[check] Failed: ${failures.join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(`[check] Passed ${steps.length} checks`);
  }
}

void main(process.argv.slice(2));
