import { attemptCounts } from './attempts';
import { isListOf, isNumber, isPairOf, isRecord, isString, itemAt } from './json';
import { ATHLETE_RESULTS_MAX, readAll } from './boundedRead';
import type { QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { clubKey, sameClub } from './clubs';
import { liftersOfEntries } from './lifterHistory';
import { countedLifterOf, soleLiftersAmong } from './lifterKeys';
import { apiRowOf, entriesOfLifter, rosterPersonKey, rowsCountedFor } from './lifterEntries';
import { normalizeName } from './names';
import { listedInSource, saysNameShared, toApiLiftingResult, unresolvedResult } from './results';
import { yearOf } from './dates';
import { meetByName } from './meetData';
import { performanceIndexes } from './performances';
import { groupAtMeet, rankedResultOf } from './placings';
import { bestRowOf, countMedals, creditsFor, divisionNamesItsClass, type GroupKind, inRosterOrder, rosterEntryFor, medalFor, placeLifters, type Medal, type Placing, type Placings } from './medals';
import { athleteGenderLabel } from './normalize';
import { compareBytes, compareCollated } from './sort';
import { RANGE_RESERVE_FOR_MEET_READS, TIMELINE_READ_BATCH, meetResultDocs, rosterDocs } from './meetReads';
import { isShownByDefault } from './federations';
import { groupBy } from './groupBy';
import { statsListings } from './statsListings';
import { hasNoMemberId } from './memberIds';
import { DOCUMENTS_ONE_QUERY_MAY_READ, INDEX_RANGES_ONE_QUERY_MAY_READ } from './readBudget';
import { apiError } from './validation';
import { ROSTER_KEYS_LOOKED_UP } from './views';

export type StatsRow = {
  key: string;
  memberId?: string;
  wso?: string;
  only_credits?: GroupKind;
  names_its_entry?: true;
  name: string;
  club: string;
  weight_class: string;
  body_weight: number;
  attempts: [number, number, number, number, number, number];
  snatch_best: number;
  cj_best: number;
  total: number;
  placings: Placings;
  other_divisions?: Placings[];
  previous_best: number | null;
};

type StatsEntry = { key: string; lifter: string | null; row: Doc<'lifting_results'>; athlete: Doc<'athletes'>; onlyCredits?: GroupKind; namesItsEntry: boolean; placings: Placings; otherDivisions: Placings[] };

export type PreviousBestWanted = { key: string; before: string; lifter?: string | null };

export type PreviousBest = PreviousBestWanted & { best: number | null };

function previousBestId({ key, before, lifter }: PreviousBestWanted): string {
  return `${key}\u0000${before}\u0000${lifter ?? ''}`;
}

async function ownEditionResults(ctx: QueryCtx, meet: string): Promise<Doc<'lifting_results'>[]> {
  const [row, stored] = await Promise.all([meetByName(ctx, meet), meetResultDocs(ctx, meet)]);
  const results = stored.filter(listedInSource);
  const newest = results.reduce((max, { date }) => (date > max ? date : max), '');
  const years = new Set((row ? [row.startDate, row.endDate] : [newest]).map(yearOf));
  return results.filter((row) => years.has(yearOf(row.date)));
}

type CountedDoc = Pick<Doc<'lifting_results'>, 'name' | 'lifterId' | 'soleLifterId' | 'lifterMatch' | 'nameShared'>;

const NO_KNOWN_LIFTER = 'no known lifter';

const statsLifterOf = (row: CountedDoc, nameIsShared: boolean): string | null => countedLifterOf(apiRowOf(row)) ?? (nameIsShared ? NO_KNOWN_LIFTER : null);

type Entrant = Doc<'athletes'>;
type WantsEntry = (entry: Entrant) => boolean;

async function meetField(ctx: QueryCtx, meet: string) {
  const [athletes, results] = await Promise.all([rosterDocs(ctx, meet), ownEditionResults(ctx, meet)]);
  const roster = groupBy(athletes.sort(inRosterOrder), (athlete) => normalizeName(athlete.name));
  return { athletes, results, roster };
}

type Field = Awaited<ReturnType<typeof meetField>>;

const namesOf = (rows: readonly Doc<'lifting_results'>[]) => new Set(rows.map((row) => normalizeName(row.name)));

const namesSharedAt = (results: readonly Doc<'lifting_results'>[]) => namesOf(results.filter(saysNameShared));

const namesWaitingAt = (results: readonly Doc<'lifting_results'>[]) => namesOf(results.filter(unresolvedResult));

function membersToCheck({ results, roster }: Field, isWanted: WantsEntry) {
  const unclear = new Set([...namesSharedAt(results), ...namesWaitingAt(results)]);
  const candidates = new Set<Entrant>();
  const needed = new Set<string>();
  for (const row of results) {
    const key = normalizeName(row.name);
    if (needed.has(key)) continue;
    const entries = roster.get(key);
    if (!entries || (entries.length === 1 && countedLifterOf(apiRowOf(row)) === null && !unclear.has(key))) continue;
    if (divisionNamesItsClass(row.age) && !entries.some(isWanted)) continue;
    needed.add(key);
    for (const entry of entries) if (entry.memberId && !hasNoMemberId(entry.memberId)) candidates.add(entry);
  }
  return [...candidates];
}

const statsTooLarge = 'This roster needs a refreshed meet statistics view';

async function liveStatsMembers(ctx: QueryCtx, field: Field, isWanted: WantsEntry) {
  const { athletes, results, roster } = field;
  const candidates = membersToCheck(field, isWanted);
  const hints = roster.size <= ROSTER_KEYS_LOOKED_UP ? roster.size : 1;
  const previous = athletes.filter(isWanted).length;
  const otherRanges = RANGE_RESERVE_FOR_MEET_READS + hints + previous;
  if (otherRanges > INDEX_RANGES_ONE_QUERY_MAY_READ) throw apiError(413, statsTooLarge);
  const matches = await liftersOfEntries(ctx, candidates, {
    otherRanges,
    documents: { left: DOCUMENTS_ONE_QUERY_MAY_READ - athletes.length - results.length - hints },
    overflow: statsTooLarge,
  });
  return new Map([...matches].map(([entry, lifter]) => [entry._id, lifter]));
}

async function statsEntries(ctx: QueryCtx, meet: string, isWanted: WantsEntry, verified?: ReadonlyMap<string, string>): Promise<StatsEntry[]> {
  const field = await meetField(ctx, meet);
  const { results, roster } = field;
  const entryLifters = verified ?? await liveStatsMembers(ctx, field, isWanted);
  const answers = results.map(toApiLiftingResult);
  const performances = performanceIndexes(answers);
  const sole = soleLiftersAmong(answers);
  const lifterOfEntry = (entry: Entrant) => entryLifters.get(entry._id) ?? null;

  const sharedNames = namesSharedAt(results);
  const waitingNames = namesWaitingAt(results);
  const entryIsUnclear = (key: string) => sharedNames.has(key) || (waitingNames.has(key) && new Set((roster.get(key) ?? []).map((entry) => clubKey(entry.club))).size > 1);
  const isEntered = (key: string, lifter: string) => (roster.get(key) ?? []).some((entry) => lifterOfEntry(entry) === lifter);
  const enteredByNameAlone = new Set(
    results.flatMap((row) => {
      const [key, lifter] = [normalizeName(row.name), countedLifterOf(apiRowOf(row))];
      return lifter !== null && !isEntered(key, lifter) ? [key] : [];
    }),
  );

  const rowsOfPerformance = groupBy(results.keys(), (index) => performances[index]);
  const divisionsNaming = (row: Doc<'lifting_results'>, index: number) =>
    [index, ...(divisionNamesItsClass(row.age) ? [] : (rowsOfPerformance.get(performances[index]) ?? []))].flatMap((each) => {
      const published = itemAt(results, each);
      return unresolvedResult(published) || published.age === undefined ? [] : [published.age];
    });

  const guessed = results.map((row, index) => {
    const key = normalizeName(row.name);
    const lifter = statsLifterOf(row, sharedNames.has(key));
    const noEntryIsTheirs = lifter === NO_KNOWN_LIFTER ? enteredByNameAlone.has(key) : lifter === null && entryIsUnclear(key);
    const named = noEntryIsTheirs ? [] : (roster.get(key) ?? []);
    const only = entryIsUnclear(key) ? null : (sole.get(key) ?? null);
    const entries = entriesOfLifter(named, lifter === NO_KNOWN_LIFTER ? null : lifter, only, lifterOfEntry, lifter !== NO_KNOWN_LIFTER);
    const isKnown = lifter !== null && lifter !== NO_KNOWN_LIFTER;
    const credits = unresolvedResult(row) ? [] : creditsFor(entries, divisionsNaming(row, index), isKnown && entries.every((entry) => lifterOfEntry(entry) === lifter));
    const [credit] = credits;
    const group = groupAtMeet(row.age, roster.get(key) ?? [], rosterEntryFor(entries, row.age), { waits: unresolvedResult(row), isUnclear: sharedNames.has(key) || waitingNames.has(key), lifterOfEntry });
    const person = unresolvedResult(row) ? `unresolved:${row._id}` : lifter === null ? `${key}\u0000${credit ? entries.indexOf(credit.athlete) : -1}` : lifter === NO_KNOWN_LIFTER ? `${key}\u0000${lifter}` : `lifter:${lifter}`;
    return { index, performance: performances[index], key, lifter, person, row, credits, group, ranked: rankedResultOf(itemAt(answers, index)) };
  });
  const known = guessed.filter(({ row }) => !unresolvedResult(row));
  const personOf = new Map(
    [...groupBy(known, ({ performance }) => performance)].map(([performance, own]) => {
      const surest = own.find(({ lifter }) => lifter !== null) ?? own.find(({ row }) => divisionNamesItsClass(row.age)) ?? own[0];
      return [performance, surest?.person] as const;
    }),
  );
  const entered = guessed.map((entry) => (unresolvedResult(entry.row) ? entry : { ...entry, person: personOf.get(entry.performance) ?? entry.person }));
  type Entered = (typeof entered)[number];
  const resultOf = ({ ranked }: Entered) => ranked;
  const placed = placeLifters(entered, { groupOf: ({ group }) => group, lifterOf: ({ person }) => person, resultOf });
  const placingsOf = new Map(placed.map(({ row, placings }) => [row, placings]));

  const credited = entered.flatMap((result) => result.credits.map((credit) => ({ ...credit, result })));
  return statsListings(credited, (own) => bestRowOf(own, resultOf)).map(({ best, others, ...listing }) => ({
    ...listing,
    key: best.key,
    lifter: best.lifter,
    row: best.row,
    placings: placingsOf.get(best) ?? [null, null, null],
    otherDivisions: others.map((entry) => placingsOf.get(entry)).filter((placings) => placings !== undefined),
  }));
}

const wantedOf = ({ key, lifter, row }: StatsEntry): PreviousBestWanted => ({ key, before: row.date, lifter });

export async function statsInputs(ctx: QueryCtx, meet: string) {
  const field = await meetField(ctx, meet);
  const sharedNames = namesSharedAt(field.results);
  const previous = new Map<string, PreviousBestWanted>();
  for (const row of field.results) {
    const key = normalizeName(row.name);
    if (!field.roster.has(key)) continue;
    const wanted = { key, before: row.date, lifter: statsLifterOf(row, sharedNames.has(key)) };
    previous.set(previousBestId(wanted), wanted);
  }
  const members = membersToCheck(field, () => true).map(({ _id, name, memberId }) => ({ id: _id, name, memberId }));
  return { members, roster: field.athletes, wanted: [...previous.values()] };
}

export async function previousBests(ctx: QueryCtx, wanted: readonly PreviousBestWanted[]): Promise<PreviousBest[]> {
  const out: PreviousBest[] = [];
  for (let i = 0; i < wanted.length; i += TIMELINE_READ_BATCH) {
    out.push(
      ...(await Promise.all(
        wanted.slice(i, i + TIMELINE_READ_BATCH).map(async (one) => ({ ...one, best: await previousBest(ctx, one.key, one.before, one.lifter ?? null) })),
      )),
    );
  }
  return out;
}

export function sameLifterRows<Row extends CountedDoc>(rows: readonly Row[], lifter: string | null): Row[] {
  const nameIsShared = lifter === NO_KNOWN_LIFTER || rows.some(saysNameShared);
  const counted = rows.map((row) => ({ ...apiRowOf(row), row }));
  return rowsCountedFor(counted, lifter === NO_KNOWN_LIFTER ? null : lifter, nameIsShared).map(({ row }) => row);
}

async function previousBest(ctx: QueryCtx, key: string, before: string, lifter: string | null): Promise<number | null> {
  const previous = await readAll(
    ctx.db
      .query('lifting_results')
      .withIndex('by_nameKey_and_date', (q) => q.eq('nameKey', key).lt('date', before)),
    ATHLETE_RESULTS_MAX,
    'results of one athlete',
  );
  let best: number | null = null;
  const shown = previous.filter((row) => isShownByDefault(row.federation));
  for (const p of sameLifterRows(shown, lifter)) {
    if (unresolvedResult(p) || p.total === undefined || !(p.total > 0)) continue;
    best = best === null ? p.total : Math.max(best, p.total);
  }
  return best;
}

export async function computeStats(
  ctx: QueryCtx,
  meet: string,
  isWanted: WantsEntry = () => true,
  known: readonly PreviousBest[] = [],
  verified?: ReadonlyMap<string, string>,
): Promise<{ rows: StatsRow[]; latest: string }> {
  const joined = await statsEntries(ctx, meet, isWanted, verified);
  const wanted = joined.filter(({ athlete }) => isWanted(athlete));
  const found = new Map(known.map((p) => [previousBestId(p), p.best]));
  const missing = wanted.map(wantedOf).filter((one) => !found.has(previousBestId(one)));
  for (const p of await previousBests(ctx, missing)) found.set(previousBestId(p), p.best);
  const latest = joined.reduce((max, { row }) => (row.date > max ? row.date : max), '');
  return { rows: wanted.map((entry) => statsRow(entry, found.get(previousBestId(wantedOf(entry))) ?? null)), latest };
}

const STATS_FORMAT = 'members-v1';

export type StatsViewItem = ['club_counts', [string, number][], typeof STATS_FORMAT] | StatsRow;

export function currentStats(items: readonly unknown[]) {
  const [header] = items;
  return Array.isArray(header) && header[2] === STATS_FORMAT ? readStatsViewItems(items) : null;
}

export function statsViewItems(rows: readonly StatsRow[], clubCounts: [string, number][]): StatsViewItem[] {
  return [['club_counts', clubCounts, STATS_FORMAT], ...rows];
}

const isStatsRow = (row: unknown): row is StatsRow => isRecord(row) && typeof row.name === 'string' && typeof row.club === 'string' && (row.memberId === undefined || typeof row.memberId === 'string');

const isClubCounts = isListOf(isPairOf(isString, isNumber));

export function readStatsViewItems(items: readonly unknown[]): { rows: StatsRow[]; club_counts: [string, number][] } {
  const [first, ...rest] = items;
  if (Array.isArray(first) && first[0] === 'club_counts' && Array.isArray(first[1])) {
    const counts: unknown = first[1];
    if (isListOf(isStatsRow)(rest) && isClubCounts(counts)) return { rows: rest, club_counts: counts };
  }
  throw new Error('malformed stats view');
}

function statsRow({ key, row, athlete, onlyCredits, namesItsEntry, placings, otherDivisions }: StatsEntry, previousBest: number | null): StatsRow {
  return {
    key,
    name: row.name,
    memberId: athlete.memberId,
    club: athlete.club,
    wso: athlete.wso ?? '',
    ...(onlyCredits ? { only_credits: onlyCredits } : {}),
    ...(onlyCredits === 'club' && namesItsEntry ? { names_its_entry: true } : {}),
    weight_class: athlete.weightClass,
    body_weight: row.bodyWeight ?? 0,
    attempts: [row.snatch1 ?? 0, row.snatch2 ?? 0, row.snatch3 ?? 0, row.cj1 ?? 0, row.cj2 ?? 0, row.cj3 ?? 0],
    snatch_best: row.snatchBest ?? 0,
    cj_best: row.cjBest ?? 0,
    total: row.total ?? 0,
    placings,
    other_divisions: otherDivisions,
    previous_best: previousBest,
  };
}

function makeRatePercent(attempts: number[]): number {
  const { taken, made } = attemptCounts(attempts);
  if (taken === 0) return 0;
  return Math.round((made / taken) * 100);
}

export function clubStats(rows: readonly StatsRow[], club: string, totalAthletes: number) {
  const clubRows = rows.filter((r) => r.only_credits !== 'wso' && sameClub(r.club, club)).sort((a, b) => compareCollated(a.name, b.name));
  const places: Placing[] = [];
  const snatchAttempts: number[] = [];
  const cjAttempts: number[] = [];
  const athleteResults = clubRows.map((r) => {
    const [snatchPlacing, cjPlacing, totalPlacing] = r.placings;
    const shown: Placings = [r.snatch_best > 0 ? snatchPlacing : null, r.cj_best > 0 ? cjPlacing : null, r.total > 0 ? totalPlacing : null];
    const [snatchMedal, cjMedal, totalMedal]: [Medal | null, Medal | null, Medal | null] = [medalFor(shown[0]), medalFor(shown[1]), medalFor(shown[2])];
    places.push(...shown, ...(r.other_divisions ?? []).flat());
    snatchAttempts.push(...r.attempts.slice(0, 3));
    cjAttempts.push(...r.attempts.slice(3));
    return {
      name: r.name,
      weight_class: r.weight_class,
      snatch_best: r.snatch_best,
      cj_best: r.cj_best,
      total: r.total,
      body_weight: r.body_weight,
      medal: totalMedal,
      snatch_medal: snatchMedal,
      cj_medal: cjMedal,
      total_medal: totalMedal,
      is_pr: r.previous_best !== null && r.total > r.previous_best,
      perfect_lifts: r.attempts.every((a) => a > 0),
    };
  });
  const { gold, silver, bronze } = countMedals(places);
  return {
    total_athletes: totalAthletes,
    gold_medals: gold,
    silver_medals: silver,
    bronze_medals: bronze,
    total_prs: athleteResults.filter((r) => r.is_pr).length,
    perfect_6_for_6: athleteResults.filter((r) => r.perfect_lifts).length,
    total_weight_lifted: athleteResults.reduce((sum, r) => sum + r.total, 0),
    snatch_make_rate: makeRatePercent(snatchAttempts),
    cj_make_rate: makeRatePercent(cjAttempts),
    combined_make_rate: makeRatePercent([...snatchAttempts, ...cjAttempts]),
    snatch_attempts: attemptCounts(snatchAttempts).taken,
    cj_attempts: attemptCounts(cjAttempts).taken,
    athlete_results: athleteResults,
  };
}

type WsoRosterEntry = {
  name: string;
  club: string;
  weightClass: string;
  gender: string;
  entryTotal: number;
  wso?: string;
  memberId?: string;
};

type WsoCoverage = 'full' | 'partial' | 'none';

type WsoMember = {
  name: string;
  gender: string;
  weight_class: string;
  club: string;
  entry_total: number;
  snatch_best: number | null;
  cj_best: number | null;
  total: number | null;
};

export function registeredWithWso(entry: { wso?: string }, wso: string): boolean {
  return entry.wso !== undefined && normalizeName(entry.wso) === normalizeName(wso);
}

function rosterEntryId(nameKey: string, club: string, weightClass: string, { memberId = '', wso }: { memberId?: string; wso?: string } = {}): string {
  return JSON.stringify([nameKey, club, weightClass, memberId, wso ?? null]);
}

const idOfEntry = (entry: WsoRosterEntry): string => rosterEntryId(normalizeName(entry.name), entry.club, entry.weightClass, { memberId: entry.memberId, wso: entry.wso ?? '' });

const idOfStatsRow = (row: StatsRow): string => rosterEntryId(row.key, row.club, row.weight_class, row);

const EVERY_ROW_IN_ONE_CLUB = 'wso';

export function matchStoredStats(rows: StatsRow[], roster: readonly WsoRosterEntry[]): StatsRow[] | null {
  if (rows.every((row) => row.memberId !== undefined)) return rows;
  const byClass = groupBy(roster, (entry) => rosterEntryId(normalizeName(entry.name), entry.club, entry.weightClass));
  const matched: StatsRow[] = [];
  for (const row of rows) {
    if (row.memberId !== undefined) {
      matched.push(row);
      continue;
    }
    const entries = byClass.get(rosterEntryId(row.key, row.club, row.weight_class));
    if (entries?.length !== 1) return null;
    matched.push({ ...row, memberId: entries[0]?.memberId, wso: entries[0]?.wso ?? '' });
  }
  return matched;
}

function entryEachStatsRowWasJoinedTo(roster: readonly WsoRosterEntry[]): Map<string, WsoRosterEntry> {
  const joined = new Map<string, WsoRosterEntry>();
  for (const entry of [...roster].sort(inRosterOrder)) {
    const ofUnnamedWso = rosterEntryId(normalizeName(entry.name), entry.club, entry.weightClass, { memberId: entry.memberId });
    for (const id of [idOfEntry(entry), ofUnnamedWso]) if (!joined.has(id)) joined.set(id, entry);
  }
  return joined;
}

function wsoCoverage(roster: readonly { wso?: string }[]): WsoCoverage {
  const labeled = roster.filter((entry) => entry.wso !== undefined && entry.wso.trim() !== '').length;
  if (labeled === roster.length) return 'full';
  return labeled === 0 ? 'none' : 'partial';
}

function wsoMember(entry: WsoRosterEntry, row: StatsRow | undefined): WsoMember {
  return {
    name: entry.name,
    gender: athleteGenderLabel(entry.gender),
    weight_class: entry.weightClass,
    club: entry.club,
    entry_total: entry.entryTotal,
    snatch_best: row ? row.snatch_best : null,
    cj_best: row ? row.cj_best : null,
    total: row ? row.total : null,
  };
}

export function wsoStats(rows: readonly StatsRow[], roster: readonly WsoRosterEntry[], wso: string) {
  const members = roster.filter((entry) => registeredWithWso(entry, wso)).sort(inRosterOrder);
  const joined = entryEachStatsRowWasJoinedTo(roster);
  const ofMembers = rows.flatMap((row) => {
    const entry = joined.get(idOfStatsRow(row));
    return entry && registeredWithWso(entry, wso) ? [{ row, id: idOfEntry(entry) }] : [];
  });
  const memberRows = ofMembers.map(({ row }) => row).filter((row) => row.only_credits !== 'club');
  const resultOfEntry = new Map<string, StatsRow>();
  for (const { row, id } of ofMembers) {
    if (row.only_credits === 'club' && !row.names_its_entry) continue;
    const kept = resultOfEntry.get(id);
    if (kept === undefined || row.total > kept.total) resultOfEntry.set(id, row);
  }
  const distinctMembers = new Set(members.map(rosterPersonKey)).size;
  return {
    ...clubStats(
      memberRows.map((row) => ({ ...row, only_credits: undefined, club: EVERY_ROW_IN_ONE_CLUB })),
      EVERY_ROW_IN_ONE_CLUB,
      distinctMembers,
    ),
    meet_athletes: new Set(roster.map(rosterPersonKey)).size,
    wso_coverage: wsoCoverage(roster),
    members: members.map((entry) => wsoMember(entry, joined.get(idOfEntry(entry)) === entry ? resultOfEntry.get(idOfEntry(entry)) : undefined)),
  };
}

export function clubAthleteCount(roster: readonly { name: string; club: string; memberId?: string }[], club: string): number {
  return new Set(roster.filter((a) => sameClub(a.club, club)).map(rosterPersonKey)).size;
}

export function clubAthleteCounts(roster: readonly { name: string; club: string; memberId?: string }[]): [string, number][] {
  const byClub = new Map<string, Set<string>>();
  for (const athlete of roster) {
    const key = clubKey(athlete.club);
    const keys = byClub.get(key) ?? new Set<string>();
    keys.add(rosterPersonKey(athlete));
    byClub.set(key, keys);
  }
  return [...byClub.entries()].map(([club, keys]): [string, number] => [club, keys.size]).sort((a, b) => compareBytes(a[0], b[0]));
}
