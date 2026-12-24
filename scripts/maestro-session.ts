import { spawn } from 'node:child_process';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';

import { SIGNAL_EXIT_CODES } from './check/exit-status';
import { processTree, signalProcesses } from './check/process-tree';
import { exitOf, isRunning, runCommand } from './effects/child-process';
import { runScript } from './effects/run-script';
import { attempt, UsageError } from './effects/script-error';
import { maestroArgsFor, sessionPort } from './metro/simgate-session';

const METRO_READY_TIMEOUT_MS = 180_000;
const METRO_POLL_MS = 1_000;
const STATUS_TIMEOUT_MS = 1_000;
const DEFAULT_APP_ID = 'com.memohnsen.meetcal';

class MetroNotReady extends Data.TaggedError('MetroNotReady')<{ message: string }> {}

const metroIsReady = (port: number) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(`http://127.0.0.1:${port}/status`, { signal });
    return (await response.text()).includes('packager-status:running');
  }).pipe(
    Effect.timeout(STATUS_TIMEOUT_MS),
    Effect.catch(() => Effect.succeed(false)),
  );

const metroReady = (port: number) =>
  metroIsReady(port).pipe(
    Effect.repeat({ until: (ready) => ready, schedule: Schedule.spaced(METRO_POLL_MS) }),
    Effect.timeoutOrElse({
      duration: METRO_READY_TIMEOUT_MS,
      orElse: () => Effect.fail(new MetroNotReady({ message: `Metro was not ready on port ${port} after ${METRO_READY_TIMEOUT_MS / 1000}s` })),
    }),
  );

const startMetro = (port: number) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const metro = spawn('expo', ['start', '--port', String(port)], {
        stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...process.env, EXPO_PUBLIC_MAESTRO_E2E: '1', CI: '1' },
      });
      metro.on('error', () => undefined);
      return metro;
    }),
    (metro) =>
      Effect.sync(() => {
        if (metro.pid !== undefined && isRunning(metro)) signalProcesses(processTree(metro.pid), 'SIGTERM');
        metro.unref();
      }),
  );

const signalled = Effect.callback<number>((resume) => {
  const exits = Object.entries(SIGNAL_EXIT_CODES).map(([signal, code]) => [signal, () => resume(Effect.succeed(code))] as const);
  for (const [signal, exit] of exits) process.on(signal, exit);
  return Effect.sync(() => {
    for (const [signal, exit] of exits) process.off(signal, exit);
  });
});

const session = Effect.fnUntraced(function* (flows: string[]) {
  const appId = process.env.APP_ID || DEFAULT_APP_ID;
  const port = yield* attempt(() => sessionPort(process.env));
  const metro = yield* startMetro(port);
  const metroStopped = exitOf('expo', metro).pipe(
    Effect.flatMap((status) => Effect.fail(new MetroNotReady({ message: `Metro exited with status ${status} before it was ready` }))),
  );
  yield* Effect.raceFirst(metroReady(port), metroStopped);

  const env = { ...process.env, APP_ID: appId };
  const bootstrap = yield* runCommand('bun', ['run', 'maestro:bootstrap'], { stdio: 'inherit', env });
  if (bootstrap !== 0) return bootstrap;
  return yield* runCommand('maestro', maestroArgsFor(appId, flows, process.env.SIMGATE_UDID), { stdio: 'inherit', env });
}, Effect.scoped);

const main = Effect.gen(function* () {
  const flows = process.argv.slice(2);
  if (flows.length === 0) return yield* new UsageError({ message: 'Usage: bun scripts/maestro-session.ts <flow or folder> [maestro test args...]' });
  return yield* Effect.raceFirst(session(flows), signalled).pipe(
    Effect.mapError((error) => new MetroNotReady({ message: `maestro-session: ${error.message}` })),
  );
});

void runScript(main);
