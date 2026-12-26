import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { settledWithin } from '@/lib/api/network-policy';
import { attempting } from '@/lib/effects';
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

type PassSource = () => Promise<AccessPass | null>;

export type HeldPassStore = {
  read: () => Promise<AccessPass | null>;
  write: (pass: AccessPass) => Promise<void>;
  forget: () => Promise<void>;
};

export const ACCESS_PASS_RESTORE_TIMEOUT_MS = 1000;

let source: PassSource | null = null;
let generation = 0;
let sourceDecision = openDecision();
let readyTime: number | null = 0;
let readyAt: Promise<number> = Promise.resolve(0);
let held: { pass: string; until: number } | null = null;
let fetching: { from: PassSource; startedAt: number; done: Promise<AccessPass | null> } | null = null;
let skipUntil = 0;
let passProblem: PassProblem = 'unreachable';
let store: HeldPassStore | null = null;
let restoring: Promise<void> | null = null;

function openDecision() {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const decision = { made: false, settled, make: () => {
    decision.made = true;
    settle();
  } };
  return decision;
}

export function resetAccessPassSourceForTests(): void {
  setAccessPassSource(null);
  sourceDecision = openDecision();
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
  return !sourceDecision.made;
}

export function accessPassGeneration(): number {
  return generation;
}

export function passCheckAnswered(askedIn: number): void {
  if (askedIn === generation) passProblem = 'unchecked';
}

function keepStored(write: (target: HeldPassStore) => Promise<void>): void {
  const target = store;
  if (!target) return;
  write(target).catch((error: unknown) => {
    console.warn('[access-pass] Could not update the stored pass', error);
  });
}

export function setAccessPassSource(next: PassSource | null, ready?: Promise<void>, heldStore?: HeldPassStore): void {
  if (source !== null) generation += 1;
  source = next;
  store = next ? (heldStore ?? null) : null;
  if (ready === undefined) {
    readyTime = Date.now();
    readyAt = Promise.resolve(readyTime);
  } else {
    readyTime = null;
    readyAt = ready.then(() => {
      const at = Date.now();
      if (source === next) readyTime = at;
      return at;
    });
  }
  held = null;
  fetching = null;
  skipUntil = 0;
  passProblem = 'unreachable';
  sourceDecision.make();
  if (store) {
    const restore = restoreHeldPass(next, store).finally(() => {
      if (restoring === restore) restoring = null;
    });
    restoring = restore;
  } else {
    restoring = null;
  }
}

async function restoreHeldPass(from: PassSource | null, target: HeldPassStore): Promise<void> {
  const stored = await target.read().catch(() => null);
  if (source !== from || held !== null || !stored) return;
  if (stored.rotatesAt <= Date.now()) return;
  held = { pass: stored.pass, until: stored.rotatesAt };
}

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
  attempting(from).pipe(
    Effect.map((pass): { pass: AccessPass | null; problem: PassProblem } => ({ pass, problem: pass === null ? 'refused' : 'unreachable' })),
    Effect.catch(({ cause }) => Effect.succeed({ pass: null, problem: cause instanceof SubscriptionUnchecked ? ('unchecked' as const) : ('unreachable' as const) })),
    Effect.map(({ pass, problem }) => {
      if (source === from) {
        passProblem = problem;
        keepPass(pass);
      }
      return pass;
    }),
  );

function fetchPass(from: PassSource): { startedAt: number; done: Promise<AccessPass | null> } {
  if (fetching?.from === from) return fetching;
  const startedAt = Date.now();
  passProblem = 'unreachable';
  const done = Effect.runPromise(
    fetchedFrom(from).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (fetching?.done === done) fetching = null;
        }),
      ),
    ),
  );
  fetching = { from, startedAt, done };
  return fetching;
}

type PassRequest = { refused?: string; retry?: boolean };

export const accessPass = Effect.fnUntraced(function* ({ refused, retry = false }: PassRequest = {}) {
  if (!sourceDecision.made && !retry) yield* settledWithin(() => sourceDecision.settled, ACCESS_PASS_READY_TIMEOUT_MS);
  const from = source;
  if (!from) return yield* passMissing;
  const restore = restoring;
  if (restore) {
    yield* settledWithin(() => restore, ACCESS_PASS_RESTORE_TIMEOUT_MS);
    if (source !== from) return yield* passMissing;
  }
  if (retry && refused !== undefined && held?.pass === refused) {
    held = null;
    keepStored((target) => target.forget());
  }
  if (held && (Date.now() < held.until || (retry && held.pass !== refused))) return held.pass;
  if (!retry && Date.now() < skipUntil) return held?.pass ?? (yield* passMissing);
  if (readyTime === null) {
    const ready = yield* settledWithin(() => readyAt, ACCESS_PASS_READY_TIMEOUT_MS);
    if (source !== from) return yield* passMissing;
    if (ready === null) return held?.pass ?? (yield* passMissing);
  }
  const { startedAt, done } = fetchPass(from);
  const deadline = retry ? Date.now() + ACCESS_PASS_LAST_WAIT_MS : startedAt + ACCESS_PASS_TIMEOUT_MS;
  const pass = yield* settledWithin(() => done, deadline - Date.now());
  if (source !== from) return yield* passMissing;
  return pass?.pass ?? held?.pass ?? (yield* passMissing);
});

export function prefetchAccessPass(): void {
  void Effect.runPromise(Effect.ignore(accessPass()));
}
