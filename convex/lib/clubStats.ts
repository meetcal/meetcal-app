import { attemptCounts } from './attempts';
import { isListOf, isNumber, isPairOf, isRecord, isString } from './json';
import { ATHLETE_RESULTS_MAX, readAll } from './boundedRead';
import type { QueryCtx } from '../_generated/server';
import type { Doc, Id } from '../_generated/dataModel';
import { clubKey, sameClub } from './clubs';
import { lifterOfEntry } from './lifterHistory';
import { apiRowOf, countedLifterOf, entriesOfLifter, rosterPersonKey, soleLiftersAmong } from './lifterKeys';
import { normalizeName } from './names';
import { listedInSource, saysNameShared, toApiLiftingResult, unresolvedResult } from './results';
import { yearOf } from './dates';
import { meetByName } from './meetData';
import { rankedResultOf } from './placings';
import { bareWeightClass, classNamedIn } from './weightClass';
import { bestRowOf, countMedals, inRosterOrder, medalFor, medalGroupOf, onlyMedalGroupOf, placeLifters, type Medal, type Placing, type Placings } from './medals';
import { athleteGenderLabel } from './normalize';
import { compareBytes, compareCollated } from './sort';
import { TIMELINE_READ_BATCH, meetResultDocs, rosterDocs } from './meetReads';
import { isShownByDefault } from './federations';
import { groupBy } from './groupBy';
import { mapInBatches } from './concurrency';

export type StatsRow = {
  key: string;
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

type StatsEntry = { key: string; lifter: string | null; row: Doc<'lifting_results'>; athlete: Doc<'athletes'>; placings: Placings; otherDivisions: Placings[] };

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

async function statsEntries(ctx: QueryCtx, meet: string): Promise<StatsEntry[]> {
  const [athletes, results] = await Promise.all([rosterDocs(ctx, meet), ownEditionResults(ctx, meet)]);
  const resultNames = new Set(results.map((row) => normalizeName(row.name)));
  const entryLifters = await liftersOfEntries(ctx, athletes.filter((athlete) => resultNames.has(normalizeName(athlete.name))));
  const sole = soleLiftersAmong(results.map(toApiLiftingResult));
  const lifterOfEntry = (entry: Doc<'athletes'>) => entryLifters.get(entry._id) ?? null;
  const roster = groupBy([...athletes].sort(inRosterOrder), (athlete) => normalizeName(athlete.name));

  const sharedNames = new Set(results.filter(saysNameShared).map((row) => normalizeName(row.name)));
  const waitingNames = new Set(results.filter(unresolvedResult).map((row) => normalizeName(row.name)));
  const entryIsUnclear = (key: string) => sharedNames.has(key) || (waitingNames.has(key) && new Set((roster.get(key) ?? []).map((entry) => clubKey(entry.club))).size > 1);
  const freeEntries = (key: string) => (roster.get(key) ?? []).filter((entry) => lifterOfEntry(entry) === null);
  const sharedClass = (key: string, age: string | undefined) => onlyMedalGroupOf(age, freeEntries(key).length > 0 ? freeEntries(key) : (roster.get(key) ?? []));
  const isEntered = (key: string, lifter: string) => (roster.get(key) ?? []).some((entry) => lifterOfEntry(entry) === lifter);
  const enteredByNameAlone = new Set(
    results.flatMap((row) => {
      const [key, lifter] = [normalizeName(row.name), countedLifterOf(apiRowOf(row))];
      return lifter !== null && !isEntered(key, lifter) ? [key] : [];
    }),
  );

  const entered = results.map((row) => {
    const key = normalizeName(row.name);
    const lifter = statsLifterOf(row, sharedNames.has(key));
    const noEntryIsTheirs = lifter === NO_KNOWN_LIFTER ? enteredByNameAlone.has(key) : lifter === null && entryIsUnclear(key);
    const named = noEntryIsTheirs ? [] : (roster.get(key) ?? []);
    const only = entryIsUnclear(key) ? null : (sole.get(key) ?? null);
    const entries = entriesOfLifter(named, lifter === NO_KNOWN_LIFTER ? null : lifter, only, lifterOfEntry, lifter !== NO_KNOWN_LIFTER);
    const athlete = rosterEntryFor(entries, row.age);
    const classIsKnown = athlete && (lifterOfEntry(athlete) !== null || !(sharedNames.has(key) || waitingNames.has(key)));
    const person = unresolvedResult(row) ? `unresolved:${row._id}` : lifter === null ? `${key}\u0000${athlete ? entries.indexOf(athlete) : -1}` : lifter === NO_KNOWN_LIFTER ? `${key}\u0000${lifter}` : `lifter:${lifter}`;
    return { key, lifter, person, row, athlete, group: unresolvedResult(row) ? onlyMedalGroupOf(row.age, roster.get(key) ?? []) : classIsKnown ? medalGroupOf(row.age, athlete) : sharedClass(key, row.age), ranked: rankedResultOf(toApiLiftingResult(row)) };
  });
  type Entered = (typeof entered)[number];
  const resultOf = ({ ranked }: Entered) => ranked;
  const placed = placeLifters(entered, { groupOf: ({ group }) => group, lifterOf: ({ person }) => person, resultOf });
  const placingsOf = new Map(placed.map(({ row, placings }) => [row, placings]));

  const joined: StatsEntry[] = [];
  const listedOnceForEachClub = ({ person, row, athlete }: Entered) => (athlete && !unresolvedResult(row) ? `${person}\u0000${clubKey(athlete.club)}` : null);
  for (const [listing, own] of groupBy(entered, listedOnceForEachClub)) {
    const best = bestRowOf(own, resultOf);
    if (listing === null || !best.athlete) continue;
    joined.push({
      key: best.key,
      lifter: best.lifter,
      row: best.row,
      athlete: best.athlete,
      placings: placingsOf.get(best) ?? [null, null, null],
      otherDivisions: own.map((entry) => (entry === best ? undefined : placingsOf.get(entry))).filter((placings) => placings !== undefined),
    });
  }
  return joined;
}

async function liftersOfEntries(ctx: QueryCtx, athletes: readonly Doc<'athletes'>[]): Promise<Map<Id<'athletes'>, string>> {
  const lifters = await mapInBatches(athletes, TIMELINE_READ_BATCH, async (athlete) => [athlete._id, athlete.memberId ? await lifterOfEntry(ctx, athlete) : null] as const);
  return new Map(lifters.flatMap(([id, lifter]) => (lifter === null ? [] : [[id, lifter] as const])));
}

function rosterEntryFor(entries: readonly Doc<'athletes'>[], age: string | undefined): Doc<'athletes'> | undefined {
  if (entries.length <= 1) return entries[0];
  const weightClass = age === undefined ? null : classNamedIn(age, 'atTheEnd');
  const inClass = weightClass === null ? [] : entries.filter((entry) => bareWeightClass(entry.weightClass) === weightClass);
  return new Set(inClass.map((entry) => clubKey(entry.club))).size === 1 ? inClass[0] : entries[0];
}

const wantedOf = ({ key, lifter, row }: StatsEntry): PreviousBestWanted => ({ key, before: row.date, lifter });

export async function statsPreviousBestKeys(ctx: QueryCtx, meet: string): Promise<PreviousBestWanted[]> {
  return (await statsEntries(ctx, meet)).map(wantedOf);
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
  const lifterOf = (row: Row) => statsLifterOf(row, nameIsShared);
  const wanted = lifter ?? (nameIsShared ? NO_KNOWN_LIFTER : null);
  const lifters = new Set([wanted, ...rows.map(lifterOf)].filter((id) => id !== null));
  if (lifters.size <= 1) return [...rows];
  return rows.filter((row) => lifterOf(row) === wanted);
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
  isWanted: (entry: Doc<'athletes'>) => boolean = () => true,
  known: readonly PreviousBest[] = [],
): Promise<{ rows: StatsRow[]; latest: string }> {
  const joined = await statsEntries(ctx, meet);
  const wanted = joined.filter(({ athlete }) => isWanted(athlete));
  const found = new Map(known.map((p) => [previousBestId(p), p.best]));
  const missing = wanted.map(wantedOf).filter((one) => !found.has(previousBestId(one)));
  for (const p of await previousBests(ctx, missing)) found.set(previousBestId(p), p.best);
  const latest = joined.reduce((max, { row }) => (row.date > max ? row.date : max), '');
  return { rows: wanted.map((entry) => statsRow(entry, found.get(previousBestId(wantedOf(entry))) ?? null)), latest };
}

export type StatsViewItem = ['club_counts', [string, number][]] | StatsRow;

export function statsViewItems(rows: readonly StatsRow[], clubCounts: [string, number][]): StatsViewItem[] {
  return [['club_counts', clubCounts], ...rows];
}

const isStatsRow = (row: unknown): row is StatsRow => isRecord(row) && typeof row.name === 'string' && typeof row.club === 'string';

const isClubCounts = isListOf(isPairOf(isString, isNumber));

export function readStatsViewItems(items: readonly unknown[]): { rows: StatsRow[]; club_counts: [string, number][] } {
  const [first, ...rest] = items;
  if (Array.isArray(first) && first[0] === 'club_counts' && Array.isArray(first[1])) {
    const counts: unknown = first[1];
    if (isListOf(isStatsRow)(rest) && isClubCounts(counts)) return { rows: rest, club_counts: counts };
  }
  throw new Error('malformed stats view');
}

function statsRow({ key, row, athlete, placings, otherDivisions }: StatsEntry, previousBest: number | null): StatsRow {
  return {
    key,
    name: row.name,
    club: athlete.club,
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
  const clubRows = rows.filter((r) => sameClub(r.club, club)).sort((a, b) => compareCollated(a.name, b.name));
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

function rosterEntryId(nameKey: string, club: string, weightClass: string): string {
  return `${nameKey}\u0000${club}\u0000${weightClass}`;
}

const idOfEntry = (entry: WsoRosterEntry): string => rosterEntryId(normalizeName(entry.name), entry.club, entry.weightClass);

const EVERY_ROW_IN_ONE_CLUB = 'wso';

function entryEachStatsRowWasJoinedTo(roster: readonly WsoRosterEntry[]): Map<string, WsoRosterEntry> {
  const joined = new Map<string, WsoRosterEntry>();
  for (const entry of [...roster].sort(inRosterOrder)) {
    const id = idOfEntry(entry);
    if (!joined.has(id)) joined.set(id, entry);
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
  const memberRows = rows.filter((row) => {
    const entry = joined.get(rosterEntryId(row.key, row.club, row.weight_class));
    return entry !== undefined && registeredWithWso(entry, wso);
  });
  const resultOfEntry = new Map<string, StatsRow>();
  for (const row of memberRows) {
    const id = rosterEntryId(row.key, row.club, row.weight_class);
    const kept = resultOfEntry.get(id);
    if (kept === undefined || row.total > kept.total) resultOfEntry.set(id, row);
  }
  const distinctMembers = new Set(members.map(rosterPersonKey)).size;
  return {
    ...clubStats(
      memberRows.map((row) => ({ ...row, club: EVERY_ROW_IN_ONE_CLUB })),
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
