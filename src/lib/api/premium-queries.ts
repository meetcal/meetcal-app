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
export const ACCESS_PASS_LAST_WAIT_MS = 15_000;
export const ACCESS_PASS_RETRY_AFTER_MS = 30_000;
export const ACCESS_PASS_MIN_HOLD_MS = 5 * 60 * 1000;
export const ACCESS_PASS_READY_TIMEOUT_MS = 5000;

type PassSource = () => Promise<AccessPass | null>;

export type HeldPassStore = {
  read: () => Promise<AccessPass | null>;
  write: (pass: AccessPass) => Promise<void>;
  forget: () => Promise<void>;
};

export const ACCESS_PASS_RESTORE_TIMEOUT_MS = 1000;

let source: PassSource | null = null;
let sourceDecision = openDecision();
let readyTime: number | null = 0;
let readyAt: Promise<number> = Promise.resolve(0);
let held: { pass: string; until: number } | null = null;
let fetching: { from: PassSource; startedAt: number; done: Promise<AccessPass | null> } | null = null;
let skipUntil = 0;
let serverRefusedPass = false;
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

export function readerHasNoEntitlement(): boolean {
  return source === null || serverRefusedPass;
}

export function awaitsAccessPassSource(): boolean {
  return !sourceDecision.made;
}

function keepStored(write: (target: HeldPassStore) => Promise<void>): void {
  const target = store;
  if (!target) return;
  write(target).catch((error: unknown) => {
    console.warn('[access-pass] Could not update the stored pass', error);
  });
}

export function setAccessPassSource(next: PassSource | null, ready?: Promise<void>, heldStore?: HeldPassStore): void {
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
  serverRefusedPass = false;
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

function fetchPass(from: PassSource): { startedAt: number; done: Promise<AccessPass | null> } {
  if (fetching?.from === from) return fetching;
  const startedAt = Date.now();
  serverRefusedPass = false;
  const done = from()
    .then(
      (pass) => ({ pass, refused: pass === null }),
      () => ({ pass: null, refused: false }),
    )
    .then(({ pass, refused }) => {
      if (source === from) {
        serverRefusedPass = refused;
        if (pass) {
          held = { pass: pass.pass, until: Math.max(pass.rotatesAt, Date.now() + ACCESS_PASS_MIN_HOLD_MS) };
          keepStored((target) => target.write(pass));
        } else {
          skipUntil = Date.now() + ACCESS_PASS_RETRY_AFTER_MS;
        }
      }
      if (fetching?.done === done) fetching = null;
      return pass;
    });
  fetching = { from, startedAt, done };
  return fetching;
}

async function until<T>(done: Promise<T>, deadline: number): Promise<T | null> {
  const wait = deadline - Date.now();
  if (wait <= 0) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), wait);
  });
  try {
    return await Promise.race([done, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function accessPassFor(
  fn: string,
  args: Record<string, unknown> = {},
  { refused, retry = false }: { refused?: string; retry?: boolean } = {},
): Promise<string | undefined> {
  if (!isPremiumCall(fn, args)) return undefined;
  if (!sourceDecision.made && !retry) await until(sourceDecision.settled, Date.now() + ACCESS_PASS_READY_TIMEOUT_MS);
  const from = source;
  if (!from) return undefined;
  if (restoring) {
    await until(restoring, Date.now() + ACCESS_PASS_RESTORE_TIMEOUT_MS);
    if (source !== from) return undefined;
  }
  if (retry && refused !== undefined && held?.pass === refused) {
    held = null;
    keepStored((target) => target.forget());
  }
  if (held && (Date.now() < held.until || (retry && held.pass !== refused))) return held.pass;
  if (!retry && Date.now() < skipUntil) return held?.pass;
  if (readyTime === null) {
    const ready = await until(readyAt, Date.now() + ACCESS_PASS_READY_TIMEOUT_MS);
    if (source !== from) return undefined;
    if (ready === null) return held?.pass;
  }
  const { startedAt, done } = fetchPass(from);
  const isLastChance = retry && refused === undefined;
  const deadline = isLastChance
    ? Date.now() + ACCESS_PASS_LAST_WAIT_MS
    : (retry ? Date.now() : startedAt) + ACCESS_PASS_TIMEOUT_MS;
  const pass = await until(done, deadline);
  if (source !== from) return undefined;
  return pass?.pass ?? held?.pass;
}

export function prefetchAccessPass(): void {
  void accessPassFor('reference:records');
}
