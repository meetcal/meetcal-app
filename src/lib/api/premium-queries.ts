import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Latch from 'effect/Latch';

import { settledWithin } from '@/lib/api/network-policy';
import { startFlight, type Flight, type Flights } from '@/lib/data/flights';
import { logged, type StorageFailed } from '@/lib/device-storage';
import { bugsAsFailures, thrownError } from '@/lib/effects';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';

export const PREMIUM_QUERY_FUNCTIONS: ReadonlySet<string> = new Set([
  'reference:records',
  'reference:recordCategories',
  'reference:standards',
  'reference:qualifyingTotals',
  'reference:qualifyingTotalCategories',
  'reference:intlRankings',
  'reference:nationalRankings',
  'reference:nationalRankingsByYear',
  'reference:wsoList',
  'reference:registrationWsos',
  'reference:wsoAgeGroups',
  'reference:wsoRecords',
  'reference:adaptiveRecords',
  'reference:clubs',
  'reference:clubAthletes',
  'reference:clubMeets',
  'reference:wsoAthletes',
  'reference:clubMeetStats',
  'reference:wsoMeetStats',
  'results:byMeet',
  'results:meetSummaries',
  'results:byNames',
  'results:recent',
  'results:yearBests',
  'results:bests',
  'results:groupMedals',
  'results:athlete',
  'results:search',
  'meets:packageForMeet',
]);

export type AccessPass = { pass: string; rotatesAt: number };

export const ACCESS_PASS_TIMEOUT_MS = 3000;
export const ACCESS_PASS_LAST_WAIT_MS = 8000;
export const ENTITLEMENT_CHECK_TIMEOUT_MS = ACCESS_PASS_LAST_WAIT_MS - 1000;
export const ACCESS_PASS_RETRY_AFTER_MS = 30_000;
export const ACCESS_PASS_MIN_HOLD_MS = 5 * 60 * 1000;
export const ACCESS_PASS_READY_TIMEOUT_MS = 5000;

export type PassProblem = 'refused' | 'unchecked' | 'unreachable';

export type PassSource = Effect.Effect<AccessPass | null, unknown>;

export type HeldPassStore = {
  read: Effect.Effect<AccessPass | null, StorageFailed>;
  write: (pass: AccessPass) => Effect.Effect<void, StorageFailed>;
  forget: Effect.Effect<void, StorageFailed>;
};

export const ACCESS_PASS_RESTORE_TIMEOUT_MS = 1000;

const FETCH = 'fetch';

let source: PassSource | null = null;
let generation = 0;
let sourceDecided = Latch.makeUnsafe();
let sourceReady: Effect.Effect<void> = Effect.void;
let held: { pass: string; until: number } | null = null;
const fetches: Flights<AccessPass | null, never, { startedAt: number }> = new Map();
let skipUntil = 0;
let passProblem: PassProblem = 'unreachable';
let store: HeldPassStore | null = null;
let restored: Effect.Effect<unknown> = Effect.void;

export function resetAccessPassSourceForTests(): void {
  setAccessPassSource(null);
  sourceDecided = Latch.makeUnsafe();
}

class PassMissing extends Data.TaggedError('PassMissing')<{ message: string; problem: PassProblem }> {}

const PASS_MISSING_MESSAGES: Record<PassProblem, string> = {
  refused: 'the reader has no subscription',
  unchecked: 'the server could not check the subscription',
  unreachable: 'no access pass arrived in time',
};

const passMissing = Effect.suspend(() => {
  const problem = source === null ? 'refused' : passProblem;
  return Effect.fail(new PassMissing({ message: PASS_MISSING_MESSAGES[problem], problem }));
});

export function awaitsAccessPassSource(): boolean {
  return !Latch.isOpen(sourceDecided);
}

export function accessPassGeneration(): number {
  return generation;
}

export function passCheckAnswered(askedIn: number): void {
  if (askedIn === generation) passProblem = 'unchecked';
}

function keepStored(change: (target: HeldPassStore) => Effect.Effect<void, StorageFailed>): void {
  if (store) Effect.runFork(change(store).pipe(bugsAsFailures, Effect.catch(logged('[access-pass] Could not update the stored pass', 'warn'))));
}

export function setAccessPassSource(next: PassSource | null, ready: Effect.Effect<void> = Effect.void, heldStore?: HeldPassStore): void {
  if (source !== null) generation += 1;
  source = next;
  store = next ? (heldStore ?? null) : null;
  sourceReady = ready;
  held = null;
  fetches.clear();
  skipUntil = 0;
  passProblem = 'unreachable';
  restored = store ? Fiber.await(Effect.runFork(heldPassRestored(next, store))) : Effect.void;
  sourceDecided.openUnsafe();
}

const heldPassRestored = (from: PassSource | null, target: HeldPassStore) =>
  target.read.pipe(
    bugsAsFailures,
    Effect.map((stored) => {
      if (source !== from || held !== null || !stored || stored.rotatesAt <= Date.now()) return;
      held = { pass: stored.pass, until: stored.rotatesAt };
    }),
    Effect.ignore,
  );

export function isPremiumCall(fn: string, args: Record<string, unknown> = {}): boolean {
  if (!PREMIUM_QUERY_FUNCTIONS.has(fn)) return false;
  return fn !== 'results:search' || (args.startDate !== undefined && args.endDate !== undefined);
}

function keepPass(pass: AccessPass | null): void {
  if (pass === null) {
    skipUntil = Date.now() + ACCESS_PASS_RETRY_AFTER_MS;
    return;
  }
  held = { pass: pass.pass, until: Math.max(pass.rotatesAt, Date.now() + ACCESS_PASS_MIN_HOLD_MS) };
  keepStored((target) => target.write(pass));
}

const fetchedFrom = (from: PassSource): Effect.Effect<AccessPass | null> =>
  from.pipe(
    bugsAsFailures,
    Effect.map((pass): { pass: AccessPass | null; problem: PassProblem } => ({ pass, problem: pass === null ? 'refused' : 'unreachable' })),
    Effect.catch((failure) => Effect.succeed({ pass: null, problem: thrownError(failure) instanceof SubscriptionUnchecked ? ('unchecked' as const) : ('unreachable' as const) })),
    Effect.map(({ pass, problem }) => {
      if (source === from) {
        passProblem = problem;
        keepPass(pass);
      }
      return pass;
    }),
  );

const passFetch = (from: PassSource) =>
  Effect.withFiber<Flight<AccessPass | null, never, { startedAt: number }>>(({ context }) => {
    const running = fetches.get(FETCH);
    if (running) return Effect.succeed(running);
    passProblem = 'unreachable';
    const details = { startedAt: Date.now() };
    return Effect.succeed({ result: startFlight(context, fetches, FETCH, fetchedFrom(from), details), details });
  });

type PassRequest = { refused?: string; retry?: boolean };

export const accessPass = Effect.fnUntraced(function* ({ refused, retry = false }: PassRequest = {}) {
  if (awaitsAccessPassSource() && !retry) yield* settledWithin(sourceDecided.await, ACCESS_PASS_READY_TIMEOUT_MS);
  const from = source;
  if (!from) return yield* passMissing;
  yield* settledWithin(restored, ACCESS_PASS_RESTORE_TIMEOUT_MS);
  if (source !== from) return yield* passMissing;
  if (retry && refused !== undefined && held?.pass === refused) {
    held = null;
    keepStored((target) => target.forget);
  }
  if (held && (Date.now() < held.until || (retry && held.pass !== refused))) return held.pass;
  if (!retry && Date.now() < skipUntil) return held?.pass ?? (yield* passMissing);
  const isReady = yield* settledWithin(sourceReady.pipe(Effect.as(true)), ACCESS_PASS_READY_TIMEOUT_MS);
  if (source !== from) return yield* passMissing;
  if (!isReady) return held?.pass ?? (yield* passMissing);
  const { result, details: { startedAt } } = yield* passFetch(from);
  const deadline = retry ? Date.now() + ACCESS_PASS_LAST_WAIT_MS : startedAt + ACCESS_PASS_TIMEOUT_MS;
  const pass = yield* settledWithin(result, deadline - Date.now());
  if (source !== from) return yield* passMissing;
  return pass?.pass ?? held?.pass ?? (yield* passMissing);
});

export function prefetchAccessPass(): void {
  Effect.runFork(Effect.ignore(accessPass()));
}
