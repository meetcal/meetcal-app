import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import { isRecord } from '@/lib/is-record';
import { matchesHistory, type HistoryMatch } from '../../../convex/lib/lifterKeys';
import { bestsKey, type BestsOwner, normalizeAthleteName, type RosterMembers, uniqueAthleteNames } from '@/lib/athletes';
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

type EnteredLifter = { name: string; memberId: string };
type Matches = Map<string, Map<string, HistoryMatch | null>>;

function readMatch(match: unknown, path: string): HistoryMatch | null {
  if (match === null) return null;
  const id = isRecord(match) ? match.unclaimedFor : match;
  if (typeof id !== 'string' || !id.trim()) throw new Error(`${path} invalid lifter match`);
  return typeof match === 'string' ? id : { unclaimedFor: id };
}

function readMatches(answer: unknown, entries: readonly EnteredLifter[], byName: Matches, path: string): void {
  if (!isRecord(answer) || answer.lifter_matches === undefined) return;
  const matches = assertArray(answer.lifter_matches, `${path}.lifter_matches`);
  if (matches.length !== entries.length) throw new Error(`${path} expected one match per entry`);
  entries.forEach(({ name, memberId }, index) => {
    const match = matches[index];
    const key = normalizeAthleteName(name);
    const members = byName.get(key) ?? new Map<string, HistoryMatch | null>();
    members.set(memberId, readMatch(match, path));
    byName.set(key, members);
  });
}

function downloadedRows(answer: unknown, byName: Matches, path: string): AthleteMeetResult[] {
  const rows = assertArray(decodeJsonText(answer, path), path).map(readApiLiftingResult);
  for (const row of rows) {
    const matches = byName.get(normalizeAthleteName(row.name));
    if (!matches) continue;
    row.matched_memberships = [];
    row.other_memberships = [];
    for (const [member, match] of matches) {
      if (match === null) continue;
      (matchesHistory(row, match) ? row.matched_memberships : row.other_memberships).push(member);
    }
  }
  return rows;
}

export const resultsByNames = Effect.fnUntraced(function* (names: readonly string[], roster?: RosterMembers, cutoffDate?: string) {
  const path = cutoffDate === undefined ? '/lifting-results/by-names' : '/lifting-results/recent';
  const fn = cutoffDate === undefined ? 'results:byNames' : 'results:recent';
  const rows: AthleteMeetResult[] = [];
  for (const chunk of chunkValues(names, NAMES_QUERY_CHUNK_SIZE)) {
    const entries = chunk.flatMap((name) =>
      Array.from(roster?.get(normalizeAthleteName(name)) ?? [], (memberId) => ({ name, memberId })));
    const batches = entries.length ? chunkValues(entries, SMALL_ROWS_NAMES_CHUNK_SIZE) : [[]];
    const matches: Matches = new Map();
    let answer: unknown;
    for (const memberships of batches) {
      const args = { names: chunk, ...(memberships.length && { memberships }), ...(cutoffDate !== undefined && { cutoffDate }) };
      answer = yield* requested({ path, fn, kind: 'query', args });
      yield* reading(() => readMatches(answer, memberships, matches, path));
    }
    rows.push(...yield* reading(() => downloadedRows(answer, matches, path)));
  }
  return rows;
});

export const recentResults = (
  names: readonly string[],
  cutoffDate: string = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS),
  roster?: RosterMembers,
) => resultsByNames(names, roster, cutoffDate);

export type YearBestsOptions = { latestWhenEmpty?: boolean };

const BESTS_PATH = '/lifting-results/bests';

type YearBests = ReturnType<typeof mapApiYearBests> & { own?: true };

const bestsAsked = (athletes: readonly BestsOwner[], cutoffDate: string, latestWhenEmpty: boolean) => {
  const memberships = athletes.flatMap(({ name, memberId }) => (memberId ? [{ name, memberId }] : []));
  return requested({
    path: BESTS_PATH,
    fn: 'results:bests',
    kind: 'query',
    args: {
      names: uniqueAthleteNames(athletes),
      ...(memberships.length && { memberships }),
      cutoffDate,
      latestWhenEmpty: latestWhenEmpty || undefined,
    },
  });
};

function readBests(answer: unknown, athletes: readonly BestsOwner[]): (readonly [string, YearBests])[] {
  const rows = parseNamedBests(assertArray(answer, BESTS_PATH), BESTS_PATH);
  const byFoldedName = new Map(rows.map((row) => [normalizeAthleteName(row.name), row]));
  return athletes.flatMap((owner) => {
    const row = byFoldedName.get(normalizeAthleteName(owner.name));
    if (!row) return [];
    const own = row.entrants.find(({ memberId }) => memberId === owner.memberId);
    return [[bestsKey(owner), own ? { ...mapApiYearBests(own.bests), own: true } : mapApiYearBests(row.bests)] as const];
  });
}

export const yearBestsOf = Effect.fnUntraced(function* (
  athletes: readonly BestsOwner[],
  cutoffDate: string = getHistoryCutoffDate(YEAR_BESTS_YEARS),
  { latestWhenEmpty = false }: YearBestsOptions = {},
) {
  const batches = yield* Effect.forEach(
    chunkValues(athletes, SMALL_ROWS_NAMES_CHUNK_SIZE),
    (chunk) =>
      bestsAsked(chunk, cutoffDate, latestWhenEmpty).pipe(
        bestsRequests.withPermits(1),
        Effect.flatMap((answer) => reading(() => readBests(answer, chunk))),
      ),
    { concurrency: BESTS_CONCURRENCY },
  );
  return Object.fromEntries<YearBests>(batches.flat());
});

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

export const athleteLookup = Effect.fnUntraced(function* ({ name, lifter, membership, other }: AthleteRequest, cutoffDate?: string) {
  const args = { name, lifter, membership, other: other ? true : undefined, cutoffDate };
  const answer = yield* requested({ path: ATHLETE_PATH, fn: 'results:athlete', kind: 'query', args });
  return yield* reading(() => readAthleteLookup(answer, ATHLETE_PATH, (json) => decodeJsonText({ json }, ATHLETE_PATH)));
});
