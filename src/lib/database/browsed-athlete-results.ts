import * as Effect from 'effect/Effect';

import { hasNamesakes, soleLifter } from '../../../convex/lib/lifterKeys';
import type { LifterCard, PRIndexes } from '@/data/types/athletes';
import type { AthleteRequest } from '@/lib/api/results-api';
import type { ApiDetails } from '@/lib/athlete-results-load';
import { normalizeAthleteName } from '@/lib/athletes';
import { isRecord } from '@/lib/is-record';
import type { AthleteMeetResult } from '@/types/athlete-results';
import { boundedCacheEntry, boundedCacheEntryWritten, OFFLINE_CACHE_KEYS } from './offline-cache';
import { readUnknown } from './cached-shapes';
import { toCachedLiftResults } from './lifting-results-blob';

export const MAX_BROWSED_ATHLETES = 12;

function browseKey({ name, lifter, membership, other }: AthleteRequest): string | null {
  const folded = normalizeAthleteName(name);
  if (!folded) return null;
  if (lifter) return `${folded}\u0000lifter:${lifter}`;
  if (other) return `${folded}\u0000other`;
  if (membership) return `${folded}\u0000member:${membership}`;
  return folded;
}

const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

function readPrIndexes(value: unknown): PRIndexes | null {
  if (!isRecord(value) || !isIndex(value.snatch) || !isIndex(value.cj) || !isIndex(value.total)) return null;
  return { snatch: value.snatch, cj: value.cj, total: value.total };
}

function readLifterCard(value: unknown): LifterCard | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.label !== 'string') return null;
  return { id: value.id, name: value.name, label: value.label };
}

function readDetails(value: unknown): ApiDetails | null {
  if (!isRecord(value)) return null;
  const prs = readPrIndexes(value.prs);
  if (!prs) return null;
  return { lifter: readLifterCard(value.lifter), prs };
}

export const browsedResults = Effect.fnUntraced(function* (request: AthleteRequest) {
  const key = browseKey(request);
  if (!key) return null;
  const entry = yield* boundedCacheEntry(OFFLINE_CACHE_KEYS.athleteResultsBrowse, key, readUnknown);
  if (!entry) return null;
  const saved = isRecord(entry.data) ? entry.data : { rows: entry.data, details: null };
  if (!Array.isArray(saved.rows)) return null;
  const rows = toCachedLiftResults(saved.rows);
  if (!rows.length || hasNamesakes(rows)) return null;
  const details = readDetails(saved.details);
  if (request.other) return rows.some((row) => row.lifter_id) ? null : { rows, details };
  const id = soleLifter(rows);
  if (id && ((request.lifter && request.lifter !== id) || (details?.lifter && details.lifter.id !== id))) return null;
  return { rows, details };
});

export const browsedResultsSaved = Effect.fnUntraced(function* (
  request: AthleteRequest,
  rows: readonly AthleteMeetResult[],
  details: ApiDetails,
) {
  const key = browseKey(request);
  if (!key || rows.length === 0) return;
  yield* boundedCacheEntryWritten(OFFLINE_CACHE_KEYS.athleteResultsBrowse, key, { rows, details }, MAX_BROWSED_ATHLETES);
});
