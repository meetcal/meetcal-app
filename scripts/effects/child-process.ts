import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../../convex/lib/errors';
import { exitStatusOf } from '../check/exit-status';

export class CommandNotStarted extends Data.TaggedError('CommandNotStarted')<{ message: string }> {}

const notStarted = (program: string, error: unknown) =>
  new CommandNotStarted({ message: `could not start ${program}: ${errorMessage(error)}` });

const ignoreErrorsNoOneWaitsFor = () => undefined;

export const spawnCommand = (
  program: string,
  args: readonly string[],
  options: SpawnOptions,
): Effect.Effect<ChildProcess, CommandNotStarted> =>
  Effect.try({
    try: () => spawn(program, args, options).on('error', ignoreErrorsNoOneWaitsFor),
    catch: (error) => notStarted(program, error),
  });

export const exitOf = (program: string, child: ChildProcess): Effect.Effect<number, CommandNotStarted> =>
  Effect.callback((resume) => {
    const onError = (error: Error) => resume(Effect.fail(notStarted(program, error)));
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => resume(Effect.succeed(exitStatusOf(code, signal)));
    child.on('error', onError);
    child.on('exit', onExit);
    return Effect.sync(() => {
      child.off('error', onError);
      child.off('exit', onExit);
    });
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
    (child) =>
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
      const child = yield* startChild(program, args, options);
      yield* forwardSignals(child, forwardedSignals);
      return yield* exitOf(program, child);
    }),
  );
