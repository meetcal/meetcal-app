import * as Effect from 'effect/Effect';

import { setWithinLimit } from '@/lib/bounded-map';
import { logged, loggedAs } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import { isRecord } from '@/lib/is-record';
import type { AthleteBests } from '@/data/types/athletes';
import { normalizeAthleteName, uniqueAthleteNames } from '@/lib/athletes';
import { readOldFormat } from '@/lib/old-formats';
import { getAthleteBestsKey, legacyAthleteKeyName } from './offline-storage-keys';
import { storedTexts, storeTexts } from './storage-batches';

export const ATHLETE_BESTS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const ATHLETE_BESTS_EMPTY_TTL_MS = 24 * 60 * 60 * 1000;

const ATHLETE_BESTS_FORMAT_VERSION = 3;
const ATHLETE_BESTS_MEMORY_LIMIT = 2000;
const memory = new Map<string, { bests: AthleteBests; fetchedAt: number }>();

export type StoredAthleteBests = {
  bests: AthleteBests;
  fetchedAt: number;
  isFresh: boolean;
  legacy?: true;
};

export function hasAnyAthleteBest(bests: AthleteBests): boolean {
  return bests.snatch_best != null || bests.cj_best != null || bests.total != null;
}

export function isAthleteBestsFresh(
  bests: AthleteBests,
  fetchedAt: number,
  now: number,
): boolean {
  const age = now - fetchedAt;
  const ttl = hasAnyAthleteBest(bests) ? ATHLETE_BESTS_TTL_MS : ATHLETE_BESTS_EMPTY_TTL_MS;
  return fetchedAt > 0 && age >= 0 && age < ttl;
}

export function rememberBests(name: string, bests: AthleteBests, fetchedAt: number): void {
  setWithinLimit(memory, normalizeAthleteName(name), { bests, fetchedAt }, ATHLETE_BESTS_MEMORY_LIMIT);
}

export function recallBests(name: string): AthleteBests | null {
  const key = normalizeAthleteName(name);
  const entry = memory.get(key);
  if (!entry) return null;
  if (isAthleteBestsFresh(entry.bests, entry.fetchedAt, Date.now())) return entry.bests;
  memory.delete(key);
  return null;
}

export function forgetBests(names?: ReadonlySet<string>): void {
  if (!names) memory.clear();
  else for (const key of names) memory.delete(key);
}

function toStoredBestsValue(value: unknown): AthleteBests | null {
  if (!isRecord(value)) return null;
  const row = value;
  const positiveOrNull = (candidate: unknown) =>
    typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
      ? candidate
      : null;
  return {
    snatch_best: positiveOrNull(row.snatch_best),
    cj_best: positiveOrNull(row.cj_best),
    total: positiveOrNull(row.total),
  };
}

function parseStoredAthleteBests(payload: string): Omit<StoredAthleteBests, 'isFresh'> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const candidate = parsed;
  if (candidate.v === ATHLETE_BESTS_FORMAT_VERSION) {
    const bests = toStoredBestsValue(candidate.bests);
    const fetchedAt =
      typeof candidate.fetchedAt === 'number' && Number.isFinite(candidate.fetchedAt)
        ? candidate.fetchedAt
        : 0;
    return bests ? { bests, fetchedAt } : null;
  }
  if (candidate.v !== undefined) return null;
  const unversioned = readOldFormat('athleteBestsWithoutVersion', () => toStoredBestsValue(parsed));
  return unversioned ? { bests: unversioned, fetchedAt: 0, legacy: true } : null;
}

export function athleteBestsSaved(
  bestsByName: Record<string, AthleteBests>,
  source: 'package' | 'lookup',
  now: number = Date.now(),
) {
  const entries: [string, string][] = [];
  const names = new Set<string>();
  for (const [name, bests] of Object.entries(bestsByName)) {
    const key = normalizeAthleteName(name);
    if (!key) continue;
    names.add(key);
    const fetchedAt = source === 'package' && !hasAnyAthleteBest(bests) ? 0 : now;
    entries.push([getAthleteBestsKey(key), JSON.stringify({ v: ATHLETE_BESTS_FORMAT_VERSION, fetchedAt, bests })]);
  }
  return storeTexts(entries).pipe(
    Effect.map(() => {
      if (source === 'package') forgetBests(names);
    }),
    Effect.tapError(logged('Error saving athlete bests:')),
  );
}

export function saveAthleteBestsBatch(bestsByName: Record<string, AthleteBests>, fetchedAt?: number): Promise<void> {
  return promised(athleteBestsSaved(bestsByName, 'lookup', fetchedAt));
}

const storedBests = Effect.fnUntraced(function* (athleteNames: readonly string[], now: number) {
  const keysByName = uniqueAthleteNames(athleteNames)
    .map((name) => ({ name, normalized: normalizeAthleteName(name) }))
    .filter(({ normalized }) => normalized.length > 0)
    .map(({ name, normalized }) => ({ name, key: getAthleteBestsKey(normalized) }));
  const payloads = yield* storedTexts(keysByName.map(({ key }) => key));
  const legacyKeys = new Map<string, string>();
  for (const { name, key } of keysByName) {
    if (payloads.get(key)) continue;
    const legacyName = legacyAthleteKeyName(name);
    if (legacyName) legacyKeys.set(name, getAthleteBestsKey(legacyName));
  }
  const legacyPayloads = yield* storedTexts(Array.from(legacyKeys.values()));
  const byName: Record<string, StoredAthleteBests> = {};
  for (const { name, key } of keysByName) {
    const legacyKey = legacyKeys.get(name);
    const payload = payloads.get(key) ?? (legacyKey ? legacyPayloads.get(legacyKey) : undefined);
    if (!payload) continue;
    const stored = parseStoredAthleteBests(payload);
    if (!stored) continue;
    byName[name] = {
      ...stored,
      isFresh: isAthleteBestsFresh(stored.bests, stored.fetchedAt, now),
    };
  }
  return byName;
});

export function getStoredAthleteBestsForNames(
  athleteNames: readonly string[],
  now: number = Date.now(),
): Promise<Record<string, StoredAthleteBests>> {
  return promised(
    storedBests(athleteNames, now).pipe(
      Effect.catch(loggedAs({}, 'Error getting cached athlete bests:')),
    ),
  );
}
