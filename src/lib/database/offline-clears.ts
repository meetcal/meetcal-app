import * as Effect from 'effect/Effect';
import * as Latch from 'effect/Latch';

export type ClearEpoch = number;

let clearCount = 0;
const lastMeetClear = new Map<string, number>();
let lastHistoryClear = 0;

type InFlightSettler = (meet: string | null) => Effect.Effect<void>;
let settleInFlight: InFlightSettler | null = null;

const runningClears = new Map<string | null, Set<Latch.Latch>>();

export function isClearRunning(meet: string): boolean {
  return runningClears.has(meet) || runningClears.has(null);
}

export const waitForClears = Effect.fnUntraced(function* (meet: string) {
  while (isClearRunning(meet)) {
    const running = [...(runningClears.get(meet) ?? []), ...(runningClears.get(null) ?? [])];
    for (const clear of running) yield* clear.await;
  }
});

export function captureClearEpoch(): ClearEpoch {
  return clearCount;
}

export function wasClearedSince(meet: string, epoch: ClearEpoch): boolean {
  return (lastMeetClear.get(meet) ?? 0) > epoch || lastHistoryClear > epoch;
}

export function registerInFlightPrefetchSettler(settler: InFlightSettler | null): void {
  settleInFlight = settler;
}

const withClear = <A, E>(meet: string | null, clear: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      clearCount += 1;
      if (meet === null) lastHistoryClear = clearCount;
      else lastMeetClear.set(meet, clearCount);
      const pending = runningClears.get(meet) ?? new Set<Latch.Latch>();
      const done = Latch.makeUnsafe();
      pending.add(done);
      runningClears.set(meet, pending);
      return { pending, done };
    }),
    () => Effect.andThen(settleInFlight?.(meet) ?? Effect.void, clear),
    ({ pending, done }) => Effect.sync(() => {
      pending.delete(done);
      if (!pending.size && runningClears.get(meet) === pending) runningClears.delete(meet);
      done.openUnsafe();
    }),
  ).pipe(Effect.uninterruptible);

export const withMeetClear = <A, E>(meet: string, clear: Effect.Effect<A, E>) => withClear(meet, clear);

export const withHistoryClear = <A, E>(clear: Effect.Effect<A, E>) => withClear(null, clear);

export function resetOfflineClearsForTests(): void {
  clearCount = 0;
  lastMeetClear.clear();
  lastHistoryClear = 0;
  runningClears.clear();
}
