import { stationCommand } from './agent-station';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { exitStatusOf, NOT_STARTED_EXIT_CODE, SIGNAL_EXIT_CODES } from './exit-status';
import {
  acquireLock,
  processStartTime,
  recordChildPid,
  releaseLock,
  sweepLeftovers,
  type LockOwner,
} from './lock';

export type RunLockedOptions = { lockPath: string; label: string };

export async function runLocked(command: string[], { lockPath, label }: RunLockedOptions): Promise<never> {
  const [program, ...args] = stationCommand(command);
  if (program === undefined) {
    console.error(`${label}: no command to run`);
    process.exit(2);
  }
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
  await acquireLock(lockPath, owner, { label });
  process.on('exit', () => releaseLock(lockPath, owner));

  const started = spawn(program, args, { stdio: 'inherit' });
  child = started;
  if (started.pid !== undefined) recordChildPid(lockPath, owner, started.pid);

  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
    started.on('error', (error) => {
      console.error(`${label}: could not start ${program}: ${error.message}`);
      resolve([NOT_STARTED_EXIT_CODE, null]);
    });
    started.on('exit', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
  });
  process.exit(exitStatusOf(code, signal));
}
