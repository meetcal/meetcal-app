import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import { normalizeAthleteName } from '@/lib/athletes';
import { promised } from '@/lib/effects';
import type { AthleteMeetResult } from '@/data/types/athletes';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate, YEAR_BESTS_YEARS } from '@/utils/dateTime';
import { assertArray, assertHasFields, assertStringArray } from '@/lib/api/api-validators';
import { decodeJsonText, reading, requested } from '@/lib/api/meetcal-api';
import { readApiLiftingResult, readAthleteLookup, mapApiYearBests, parseNamedBests } from '@/lib/api/api-athlete-mappers';

export const NAMES_QUERY_CHUNK_SIZE = 40;

export const SMALL_ROWS_NAMES_CHUNK_SIZE = 100;

const BESTS_CONCURRENCY = 3;
const bestsRequests = Semaphore.makeUnsafe(BESTS_CONCURRENCY);

function chunkValues<T>(values: readonly T[], size: number): T[][] {
  if (values.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
}

const resultsForNames = Effect.fnUntraced(function* (
  path: string,
  fn: string,
  names: readonly string[],
  args: Record<string, unknown> = {},
) {
  const rows: AthleteMeetResult[] = [];
  for (const chunk of chunkValues(names, NAMES_QUERY_CHUNK_SIZE)) {
    const answer = yield* requested({ path, fn, kind: 'query', args: { names: chunk, ...args } });
    rows.push(...(yield* reading(() => assertArray(decodeJsonText(answer, path), path).map(readApiLiftingResult))));
  }
  return rows;
});

export const resultsByNames = (names: readonly string[]) => resultsForNames('/lifting-results/by-names', 'results:byNames', names);

export const recentResults = (names: readonly string[], cutoffDate: string = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS)) =>
  resultsForNames('/lifting-results/recent', 'results:recent', names, { cutoffDate });

export type YearBestsOptions = { latestWhenEmpty?: boolean };

export async function fetchApiYearBestsByNames(
  names: string[],
  cutoffDate: string = getHistoryCutoffDate(YEAR_BESTS_YEARS),
  { latestWhenEmpty = false }: YearBestsOptions = {},
): Promise<Record<string, ReturnType<typeof mapApiYearBests>>> {
  if (names.length === 0) return {};
  const byFoldedName = new Map<string, ReturnType<typeof mapApiYearBests>>();
  const path = '/lifting-results/bests';
  const batches = await promised(Effect.forEach(
    chunkValues(names, SMALL_ROWS_NAMES_CHUNK_SIZE),
    (chunk) => requested({ path, fn: 'results:bests', kind: 'query', args: {
      names: chunk, cutoffDate, latestWhenEmpty: latestWhenEmpty || undefined,
    } }).pipe(
      bestsRequests.withPermits(1),
      Effect.flatMap((answer) => reading(() => parseNamedBests(assertArray(answer, path), path))),
    ),
    { concurrency: BESTS_CONCURRENCY },
  ));
  for (const rows of batches) {
    for (const { name, bests } of rows) {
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

const SEARCH_PATH = '/search';

export const athleteSearch = Effect.fnUntraced(function* (query: string, startDate?: string, endDate?: string) {
  const answer = yield* requested({ path: SEARCH_PATH, fn: 'results:search', kind: 'query', args: { query, startDate, endDate } });
  return yield* reading(() => {
    const response = assertHasFields(answer, SEARCH_PATH, ['matched_name', 'suggestions', 'results']);
    const suggestions = assertStringArray(response.suggestions, `${SEARCH_PATH}.suggestions`);
    const results = assertArray(response.results, `${SEARCH_PATH}.results`);
    return {
      matchedName: typeof response.matched_name === 'string' ? response.matched_name : null,
      suggestions,
      results: results.map(readApiLiftingResult),
      truncated: response.truncated === true,
    };
  });
});

export type AthleteRequest = { name: string; lifter?: string; membership?: string; other?: boolean };

const ATHLETE_PATH = '/lifting-results/athlete';

export const athleteLookup = Effect.fnUntraced(function* ({ name, lifter, membership, other }: AthleteRequest) {
  const args = { name, lifter, membership, other: other ? true : undefined };
  const answer = yield* requested({ path: ATHLETE_PATH, fn: 'results:athlete', kind: 'query', args });
  return yield* reading(() => readAthleteLookup(answer, ATHLETE_PATH, (json) => decodeJsonText({ json }, ATHLETE_PATH)));
});
