import * as Effect from 'effect/Effect';

import { setWithinLimit } from '@/lib/bounded-map';
import { logged, loggedAs } from '@/lib/device-storage';
import { isRecord } from '@/lib/is-record';
import type { AthleteBests } from '@/data/types/athletes';
import { bestsKey, type BestsOwner, normalizeAthleteName, uniqueBestsOwners } from '@/lib/athletes';
import { readOldFormat } from '@/lib/old-formats';
import { getAthleteBestsKey, legacyAthleteKeyName } from './offline-storage-keys';
import { storedTexts, storeTexts } from './storage-batches';

export const ATHLETE_BESTS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const ATHLETE_BESTS_RECHECK_TTL_MS = 24 * 60 * 60 * 1000;

const ATHLETE_BESTS_FORMAT_VERSION = 3;
const ATHLETE_BESTS_MEMORY_LIMIT = 2000;
type CheckedBests = { bests: AthleteBests; fetchedAt: number; own?: boolean };

const memory = new Map<string, CheckedBests & { nameKey: string }>();

export type StoredAthleteBests = {
  bests: AthleteBests;
  fetchedAt: number;
  isFresh: boolean;
  own?: true;
  partial?: true;
  legacy?: true;
};

export function hasAnyAthleteBest(bests: AthleteBests): boolean {
  return bests.snatch_best != null || bests.cj_best != null || bests.total != null;
}

export function isAthleteBestsFresh({ bests, fetchedAt, own }: CheckedBests, now: number): boolean {
  const age = now - fetchedAt;
  const isKeptCurrentBySyncs = hasAnyAthleteBest(bests) && !own;
  const ttl = isKeptCurrentBySyncs ? ATHLETE_BESTS_TTL_MS : ATHLETE_BESTS_RECHECK_TTL_MS;
  return fetchedAt > 0 && age >= 0 && age < ttl;
}

function storageKeyOf({ name, memberId }: BestsOwner): string {
  return getAthleteBestsKey(normalizeAthleteName(name), memberId);
}

export function rememberBests(owner: BestsOwner, { bests, fetchedAt, own }: CheckedBests): void {
  const nameKey = normalizeAthleteName(owner.name);
  setWithinLimit(memory, storageKeyOf(owner), { nameKey, bests, fetchedAt, own }, ATHLETE_BESTS_MEMORY_LIMIT);
}

export function recallBests(owner: BestsOwner): AthleteBests | null {
  const key = storageKeyOf(owner);
  const entry = memory.get(key);
  if (!entry) return null;
  if (isAthleteBestsFresh(entry, Date.now())) return entry.bests;
  memory.delete(key);
  return null;
}

export function forgetBests(names?: ReadonlySet<string>): void {
  for (const [key, { nameKey }] of memory) if (!names || names.has(nameKey)) memory.delete(key);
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
    if (!bests) return null;
    return { bests, fetchedAt, ...(candidate.own === true && { own: true }), ...(candidate.partial === true && { partial: true }) };
  }
  if (candidate.v !== undefined) return null;
  const unversioned = readOldFormat('athleteBestsWithoutVersion', () => toStoredBestsValue(parsed));
  return unversioned ? { bests: unversioned, fetchedAt: 0, legacy: true } : null;
}

export type SavedBests = { owner: BestsOwner; bests: AthleteBests; own?: boolean };

export function athleteBestsSaved(
  saved: readonly SavedBests[],
  source: 'package' | 'history' | 'lookup',
  now: number = Date.now(),
) {
  const entries: [string, string][] = [];
  const names = new Set<string>();
  for (const { owner, bests, own } of saved) {
    const name = normalizeAthleteName(owner.name);
    if (!name) continue;
    names.add(name);
    const partial = source === 'package' && !hasAnyAthleteBest(bests);
    entries.push([storageKeyOf(owner), JSON.stringify({ v: ATHLETE_BESTS_FORMAT_VERSION, fetchedAt: now, bests, own: own || undefined, partial: partial || undefined })]);
  }
  return storeTexts(entries).pipe(
    Effect.map(() => {
      if (source !== 'lookup') forgetBests(names);
    }),
    Effect.tapError(logged('Error saving athlete bests:')),
  );
}

type ParsedBests = Omit<StoredAthleteBests, 'isFresh'>;

function answered(entry: ParsedBests, now: number): StoredAthleteBests {
  return { ...entry, isFresh: !entry.partial && isAthleteBestsFresh(entry, now) };
}

function memberAnswer(ofMember: ParsedBests | null, ofName: ParsedBests | null, now: number): StoredAthleteBests | null {
  if (!ofMember) return ofName && { ...ofName, isFresh: false };
  const isNameNewer = !ofMember.own && ofName !== null && ofName.fetchedAt > ofMember.fetchedAt;
  if (!isNameNewer) return answered(ofMember, now);
  if (!hasAnyAthleteBest(ofName.bests)) return { ...ofName, isFresh: false };
  if (!hasAnyAthleteBest(ofMember.bests)) return { ...ofMember, isFresh: false };
  return answered({ ...ofName, fetchedAt: ofMember.fetchedAt }, now);
}

export const storedBests = Effect.fnUntraced(function* (athletes: readonly BestsOwner[], now: number) {
  const owners = uniqueBestsOwners(athletes).filter(({ name }) => normalizeAthleteName(name).length > 0);
  const payloads = yield* storedTexts([...new Set(owners.flatMap((owner) => [storageKeyOf(owner), storageKeyOf({ name: owner.name })]))]);
  const legacyKeys = new Map<string, string>();
  for (const { name } of owners) {
    const legacyName = payloads.get(storageKeyOf({ name })) ? null : legacyAthleteKeyName(name);
    if (legacyName) legacyKeys.set(name, getAthleteBestsKey(legacyName));
  }
  const legacyPayloads = yield* storedTexts(Array.from(new Set(legacyKeys.values())));
  const parsed = (payload: string | null | undefined) => (payload ? parseStoredAthleteBests(payload) : null);
  const byOwner: Record<string, StoredAthleteBests> = {};
  for (const owner of owners) {
    const { name, memberId } = owner;
    const legacyKey = legacyKeys.get(name);
    const ofName = parsed(payloads.get(storageKeyOf({ name })) ?? (legacyKey ? legacyPayloads.get(legacyKey) : undefined));
    const stored = memberId ? memberAnswer(parsed(payloads.get(storageKeyOf(owner))), ofName, now) : ofName && answered(ofName, now);
    if (stored) byOwner[bestsKey(owner)] = stored;
  }
  return byOwner;
});

export const storedAthleteBests = (athletes: readonly BestsOwner[], now: number = Date.now()) =>
  storedBests(athletes, now).pipe(
    Effect.catch(loggedAs<Record<string, StoredAthleteBests>>({}, 'Error getting cached athlete bests:')),
  );

export const namesWithOwnBestsDue = Effect.fnUntraced(function* (athletes: readonly BestsOwner[]) {
  const stored = yield* storedBests(athletes, Date.now());
  return athletes.filter((owner) => stored[bestsKey(owner)]?.own && !stored[bestsKey(owner)]?.isFresh).map(({ name }) => name);
});
