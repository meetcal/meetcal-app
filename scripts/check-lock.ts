import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { stationCommand } from './check/agent-station';
import { exitStatusOf, NOT_STARTED_EXIT_CODE, SIGNAL_EXIT_CODES } from './check/exit-status';
import { acquireLock, defaultLockPath, processStartTime, recordChildPid, releaseLock, sweepLeftovers, type LockOwner } from './check/lock';

async function main(): Promise<void> {
  const [program, ...args] = stationCommand(process.argv.slice(2));
  if (program === undefined) {
    console.error('Usage: bun scripts/check-lock.ts <command> [args...]');
    process.exit(2);
  }
  const lockPath = defaultLockPath();
  const owner: LockOwner = {
    pid: process.pid,
    pidStartedAt: processStartTime(process.pid),
    worktree: process.cwd(),
    startedAtMs: Date.now(),
    token: randomUUID(),
  };

  let child: ChildProcess | undefined;
  for (const signal of Object.keys(SIGNAL_EXIT_CODES) as NodeJS.Signals[]) {
    process.on(signal, () => {
      if (child) child.kill(signal);
      else process.exit(SIGNAL_EXIT_CODES[signal]);
    });
  }

  sweepLeftovers(lockPath);
  await acquireLock(lockPath, owner);
  process.on('exit', () => releaseLock(lockPath, owner));

  child = spawn(program, args, { stdio: 'inherit' });
  if (child.pid !== undefined) recordChildPid(lockPath, owner, child.pid);
  child.on('error', (error) => {
    console.error(`local checks: could not start ${program}: ${error.message}`);
    process.exit(NOT_STARTED_EXIT_CODE);
  });
  child.on('exit', (code, signal) => process.exit(exitStatusOf(code, signal)));
}

void main();
