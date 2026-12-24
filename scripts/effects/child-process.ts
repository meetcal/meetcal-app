import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../convex/lib/errors';
import { exitStatusOf } from '../check/exit-status';

export class CommandNotStarted extends Data.TaggedError('CommandNotStarted')<{ message: string }> {}

const notStarted = (program: string, error: unknown) =>
  new CommandNotStarted({ message: `could not start ${program}: ${errorMessage(error)}` });

export type StartedCommand = { child: ChildProcess; exitStatus: Effect.Effect<number, CommandNotStarted> };

const exitStatusFromTheStart = (program: string, child: ChildProcess): StartedCommand['exitStatus'] => {
  const outcome = new Promise<StartedCommand['exitStatus']>((resolve) => {
    child.on('error', (error) => resolve(Effect.fail(notStarted(program, error))));
    child.on('exit', (code, signal) => resolve(Effect.succeed(exitStatusOf(code, signal))));
  });
  return Effect.flatten(Effect.promise(() => outcome));
};

export const spawnCommand = (
  program: string,
  args: readonly string[],
  options: SpawnOptions,
): Effect.Effect<StartedCommand, CommandNotStarted> =>
  Effect.try({
    try: () => {
      const child = spawn(program, args, options);
      return { child, exitStatus: exitStatusFromTheStart(program, child) };
    },
    catch: (error) => notStarted(program, error),
  });

const forwardSignals = (child: ChildProcess, signals: readonly NodeJS.Signals[]) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const forwards = signals.map((signal) => [signal, () => child.kill(signal)] as const);
      for (const [signal, forward] of forwards) process.on(signal, forward);
      return forwards;
    }),
    (forwards) =>
      Effect.sync(() => {
        for (const [signal, forward] of forwards) process.off(signal, forward);
      }),
  );

export const isRunning = (child: ChildProcess): boolean => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

const startChild = (program: string, args: readonly string[], options: SpawnOptions) =>
  Effect.acquireRelease(
    spawnCommand(program, args, options),
    ({ child }) =>
      Effect.sync(() => {
        if (isRunning(child)) child.kill('SIGTERM');
        child.unref();
      }),
  );

export const runCommand = (
  program: string,
  args: readonly string[],
  options: SpawnOptions,
  forwardedSignals: readonly NodeJS.Signals[] = [],
): Effect.Effect<number, CommandNotStarted> =>
  Effect.scoped(
    Effect.gen(function* () {
      const { child, exitStatus } = yield* startChild(program, args, options);
      yield* forwardSignals(child, forwardedSignals);
      return yield* exitStatus;
    }),
  );
