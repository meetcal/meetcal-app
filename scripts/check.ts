import { changedPaths } from './check/change-scope';
import { checkSteps, planChecks } from './check/plan';
import { MACHINE_BUSY_EXIT_CODE, runSteps } from './check/run-steps';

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
  const results = await runSteps(steps);
  if (results.at(-1)?.status === MACHINE_BUSY_EXIT_CODE) {
    process.exitCode = MACHINE_BUSY_EXIT_CODE;
    return;
  }
  const failures = results.filter(({ status }) => status !== 0).map(({ step, status }) => `${step.name} (${status})`);
  if (failures.length > 0) {
    console.error(`[check] Failed: ${failures.join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(`[check] Passed ${steps.length} checks`);
  }
}

void main(process.argv.slice(2));
