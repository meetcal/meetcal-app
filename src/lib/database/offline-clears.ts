export type ClearEpoch = number;

let clearCount = 0;
const lastMeetClear = new Map<string, number>();
let lastHistoryClear = 0;

type InFlightSettler = (meet: string | null) => Promise<void>;
let settleInFlight: InFlightSettler | null = null;

const runningClears = new Map<string | null, Set<Promise<unknown>>>();

function track<T>(key: string | null, run: Promise<T>): Promise<T> {
  const set = runningClears.get(key) ?? new Set<Promise<unknown>>();
  runningClears.set(key, set);
  set.add(run);
  const done = () => {
    set.delete(run);
    if (set.size === 0 && runningClears.get(key) === set) runningClears.delete(key);
  };
  run.then(done, done);
  return run;
}

export function isClearRunning(meet: string): boolean {
  return runningClears.has(meet) || runningClears.has(null);
}

export async function waitForClears(meet: string): Promise<void> {
  while (isClearRunning(meet)) {
    const running = [...(runningClears.get(meet) ?? []), ...(runningClears.get(null) ?? [])];
    await Promise.all(running.map((run) => run.catch(() => undefined)));
  }
}

export function captureClearEpoch(): ClearEpoch {
  return clearCount;
}

export function wasClearedSince(meet: string, epoch: ClearEpoch): boolean {
  return (lastMeetClear.get(meet) ?? 0) > epoch || lastHistoryClear > epoch;
}

export function registerInFlightPrefetchSettler(settler: InFlightSettler | null): void {
  settleInFlight = settler;
}

export function runMeetClear<T>(meet: string, clear: () => Promise<T>): Promise<T> {
  clearCount += 1;
  lastMeetClear.set(meet, clearCount);
  return track(
    meet,
    (async () => {
      await settleInFlight?.(meet);
      return clear();
    })(),
  );
}

export function runHistoryClear<T>(clear: () => Promise<T>): Promise<T> {
  clearCount += 1;
  lastHistoryClear = clearCount;
  return track(
    null,
    (async () => {
      await settleInFlight?.(null);
      return clear();
    })(),
  );
}

export function resetOfflineClearsForTests(): void {
  clearCount = 0;
  lastMeetClear.clear();
  lastHistoryClear = 0;
  runningClears.clear();
}
