import * as Effect from 'effect/Effect';

import { isRecord } from '@/lib/is-record';
import { normalizeAthleteName } from '@/lib/athletes';
import type { AthleteMeetResult } from '@/data/types/athletes';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate, YEAR_BESTS_YEARS } from '@/utils/dateTime';
import { assertArray, assertHasFields, assertStringArray } from '@/lib/api/api-validators';
import { decodeJsonText, reading, readQuery, requested } from '@/lib/api/meetcal-api';
import { readApiLiftingResult, readAthleteLookup, mapApiYearBests, parseNamedBests } from '@/lib/api/api-athlete-mappers';

export const NAMES_QUERY_CHUNK_SIZE = 40;

export const SMALL_ROWS_NAMES_CHUNK_SIZE = 100;

function chunkValues<T>(values: readonly T[], size: number): T[][] {
  if (values.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
}

const BY_NAMES_PATH = '/lifting-results/by-names';

type Memberships = ReadonlyMap<string, ReadonlySet<string>>;
type EnteredLifter = { name: string; memberId: string };

const membershipKey = (name: string, id: string) => JSON.stringify([normalizeAthleteName(name), id]);

function readMatches(answer: unknown, entries: readonly EnteredLifter[], byLifter: Map<string, string[]>): void {
  if (!isRecord(answer) || answer.lifter_matches === undefined) return;
  const matches = assertArray(answer.lifter_matches, `${BY_NAMES_PATH}.lifter_matches`);
  if (matches.length !== entries.length) throw new Error(`${BY_NAMES_PATH} expected one match per entry`);
  entries.forEach(({ name, memberId }, index) => {
    const id = matches[index];
    if (id === null) return;
    if (typeof id !== 'string' || !id.trim()) throw new Error(`${BY_NAMES_PATH} invalid lifter match`);
    const key = membershipKey(name, id);
    const members = byLifter.get(key) ?? [];
    members.push(memberId);
    byLifter.set(key, members);
  });
}

function downloadedRows(answer: unknown, byLifter: ReadonlyMap<string, string[]>): AthleteMeetResult[] {
  const rows = assertArray(decodeJsonText(answer, BY_NAMES_PATH), BY_NAMES_PATH).map(readApiLiftingResult);
  for (const row of rows) {
    if (!row.lifter_id) continue;
    const members = byLifter.get(membershipKey(row.name, row.lifter_id));
    if (members) row.matched_memberships = members;
  }
  return rows;
}

export const resultsByNames = Effect.fnUntraced(function* (names: readonly string[], roster?: Memberships) {
  const rows: AthleteMeetResult[] = [];
  for (const chunk of chunkValues(names, NAMES_QUERY_CHUNK_SIZE)) {
    const entries = chunk.flatMap((name) =>
      Array.from(roster?.get(normalizeAthleteName(name)) ?? [], (memberId) => ({ name, memberId })));
    const batches = entries.length ? chunkValues(entries, SMALL_ROWS_NAMES_CHUNK_SIZE) : [[]];
    const byLifter = new Map<string, string[]>();
    let answer: unknown;
    for (const memberships of batches) {
      const args = memberships.length ? { names: chunk, memberships } : { names: chunk };
      answer = yield* requested({ path: BY_NAMES_PATH, fn: 'results:byNames', kind: 'query', args });
      yield* reading(() => readMatches(answer, memberships, byLifter));
    }
    rows.push(...yield* reading(() => downloadedRows(answer, byLifter)));
  }
  return rows;
});

export async function fetchApiRecentResultsByNames(
  names: string[],
  cutoffDate: string = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS),
): Promise<AthleteMeetResult[]> {
  if (names.length === 0) return [];
  const rows: AthleteMeetResult[] = [];
  for (const chunk of chunkValues(names, NAMES_QUERY_CHUNK_SIZE)) {
    const part = assertArray(
      decodeJsonText(
        await readQuery('/lifting-results/recent', 'results:recent', { names: chunk, cutoffDate }),
        '/lifting-results/recent',
      ),
      '/lifting-results/recent',
    );
    rows.push(...part.map(readApiLiftingResult));
  }
  return rows;
}

export type YearBestsOptions = { latestWhenEmpty?: boolean };

export async function fetchApiYearBestsByNames(
  names: string[],
  cutoffDate: string = getHistoryCutoffDate(YEAR_BESTS_YEARS),
  { latestWhenEmpty = false }: YearBestsOptions = {},
): Promise<Record<string, ReturnType<typeof mapApiYearBests>>> {
  if (names.length === 0) return {};
  const byFoldedName = new Map<string, ReturnType<typeof mapApiYearBests>>();
  for (const chunk of chunkValues(names, SMALL_ROWS_NAMES_CHUNK_SIZE)) {
    const rows = assertArray(
      await readQuery('/lifting-results/bests', 'results:bests', {
        names: chunk,
        cutoffDate,
        latestWhenEmpty: latestWhenEmpty || undefined,
      }),
      '/lifting-results/bests',
    );
    for (const { name, bests } of parseNamedBests(rows, '/lifting-results/bests')) {
      byFoldedName.set(normalizeAthleteName(name), mapApiYearBests(bests));
    }
  }
  const byName: Record<string, ReturnType<typeof mapApiYearBests>> = {};
  for (const name of names) {
    const bests = byFoldedName.get(normalizeAthleteName(name));
    if (bests) byName[name] = bests;
  }
  return byName;
}

export async function searchApi(query: string, startDate?: string, endDate?: string) {
  const response = assertHasFields(
    await readQuery('/search', 'results:search', { query, startDate, endDate }),
    '/search',
    ['matched_name', 'suggestions', 'results'],
  );
  const suggestions = assertStringArray(response.suggestions, '/search.suggestions');
  const results = assertArray(response.results, '/search.results');
  return {
    matchedName: typeof response.matched_name === 'string' ? response.matched_name : null,
    suggestions,
    results: results.map(readApiLiftingResult),
    truncated: response.truncated === true,
  };
}

export type AthleteRequest = { name: string; lifter?: string; membership?: string; other?: boolean };

const ATHLETE_PATH = '/lifting-results/athlete';

export const athleteLookup = Effect.fnUntraced(function* ({ name, lifter, membership, other }: AthleteRequest) {
  const cutoffDate = getHistoryCutoffDate(YEAR_BESTS_YEARS);
  const args = { name, lifter, membership, other: other ? true : undefined, cutoffDate };
  const answer = yield* requested({ path: ATHLETE_PATH, fn: 'results:athlete', kind: 'query', args });
  return yield* reading(() => readAthleteLookup(answer, ATHLETE_PATH, (json) => decodeJsonText({ json }, ATHLETE_PATH)));
});
