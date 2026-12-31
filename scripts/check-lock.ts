import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { elsewhereCommand, REFUSED_ELSEWHERE_EXIT_CODE, stationCommand } from './check/agent-station';
import { exitStatusOf, NOT_STARTED_EXIT_CODE, SIGNAL_EXIT_CODES } from './check/exit-status';
import { acquireLock, defaultLockPath, processStartTime, recordChildPid, releaseLock, sweepLeftovers, type LockOwner } from './check/lock';

const DEFAULT_LOCAL_WAIT_MS = 180_000;
const requestedWaitMs = Number(process.env.MEETCAL_CHECK_LOCAL_WAIT_MS ?? DEFAULT_LOCAL_WAIT_MS);
const LOCAL_WAIT_MS = Number.isFinite(requestedWaitMs) ? requestedWaitMs : DEFAULT_LOCAL_WAIT_MS;

const ENV_WITHOUT_LOCK_SETTINGS: NodeJS.ProcessEnv = { ...process.env, MEETCAL_CHECK_LOCAL_WAIT_MS: undefined, MEETCAL_CHECK_LOCK_PATH: undefined };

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
  let stopped: NodeJS.Signals | undefined;
  for (const signal of Object.keys(SIGNAL_EXIT_CODES) as NodeJS.Signals[]) {
    process.on(signal, () => {
      stopped = signal;
      if (child) child.kill(signal);
      else process.exit(SIGNAL_EXIT_CODES[signal]);
    });
  }

  const nextPath = `${lockPath}.next`;
  sweepLeftovers(lockPath);
  sweepLeftovers(nextPath);
  const run = (command: string, commandArgs: readonly string[], { env, started }: { env?: NodeJS.ProcessEnv; started?: (pid: number) => void } = {}): Promise<number> =>
    new Promise((resolve) => {
      child = spawn(command, commandArgs, { stdio: 'inherit', env });
      if (child.pid !== undefined) started?.(child.pid);
      child.on('error', (error) => {
        console.error(`local checks: could not start ${command}: ${error.message}`);
        resolve(NOT_STARTED_EXIT_CODE);
      });
      child.on('exit', (code, signal) => resolve(exitStatusOf(code, signal)));
    });

  const takeNextPlace = () => acquireLock(nextPath, owner, { maxWaitMs: 0 });
  const leaveNextPlace = () => releaseLock(nextPath, owner);
  process.on('exit', leaveNextPlace);
  const acquired =
    (await acquireLock(lockPath, owner, { maxWaitMs: 0 })) ||
    ((await takeNextPlace()) && (await acquireLock(lockPath, owner, { maxWaitMs: LOCAL_WAIT_MS })));
  if (!acquired) {
    const [binary, ...elsewhereArgs] = elsewhereCommand(station) ?? [];
    if (binary !== undefined) {
      leaveNextPlace();
      const code = await run(binary, elsewhereArgs, { env: ENV_WITHOUT_LOCK_SETTINGS });
      if (code !== REFUSED_ELSEWHERE_EXIT_CODE) process.exit(code);
      if (stopped) process.exit(SIGNAL_EXIT_CODES[stopped as keyof typeof SIGNAL_EXIT_CODES]);
      child = undefined;
    }
    await acquireLock(lockPath, owner, {
      sleep: async (ms) => {
        await takeNextPlace();
        await sleep(ms);
      },
    });
  }
  leaveNextPlace();
  process.on('exit', () => releaseLock(lockPath, owner));
  process.exit(await run(program, args, { started: (pid) => recordChildPid(lockPath, owner, pid) }));
}

void main();
