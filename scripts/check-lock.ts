import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { elsewhereCommand, REFUSED_ELSEWHERE_EXIT_CODE, stationCommand } from './check/agent-station';
import { exitStatusOf, NOT_STARTED_EXIT_CODE, SIGNAL_EXIT_CODES } from './check/exit-status';
import { acquireLock, defaultLockPath, joinQueue, processStartTime, recordChildPid, releaseLock, sweepLeftovers, type LockOwner } from './check/lock';

const LOCAL_WAIT_MS = Number(process.env.MEETCAL_CHECK_LOCAL_WAIT_MS ?? 180_000);

async function main(): Promise<void> {
  const station = stationCommand(process.argv.slice(2));
  const [program, ...args] = station;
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
  const run = (command: string, commandArgs: readonly string[], started?: (pid: number) => void): Promise<number> =>
    new Promise((resolve) => {
      child = spawn(command, commandArgs, { stdio: 'inherit' });
      if (child.pid !== undefined) started?.(child.pid);
      child.on('error', (error) => {
        console.error(`local checks: could not start ${command}: ${error.message}`);
        resolve(NOT_STARTED_EXIT_CODE);
      });
      child.on('exit', (code, signal) => resolve(exitStatusOf(code, signal)));
    });

  let queue = joinQueue(lockPath);
  process.on('exit', () => queue.leave());
  if (!(await acquireLock(lockPath, owner, { maxWaitMs: queue.ahead > 0 ? 0 : LOCAL_WAIT_MS }))) {
    const [binary, ...elsewhereArgs] = elsewhereCommand(station) ?? [];
    if (binary !== undefined) {
      queue.leave();
      const code = await run(binary, elsewhereArgs);
      if (code !== REFUSED_ELSEWHERE_EXIT_CODE) process.exit(code);
      child = undefined;
      queue = joinQueue(lockPath);
    }
    await acquireLock(lockPath, owner);
  }
  queue.leave();
  process.on('exit', () => releaseLock(lockPath, owner));
  process.exit(await run(program, args, (pid) => recordChildPid(lockPath, owner, pid)));
}

void main();
