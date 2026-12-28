import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { readAll, SUPPRESSED_ATHLETES_MAX } from './boundedRead';
import { BIRTH_YEAR_TOLERANCE, fitsDivision } from './lifters';
import { lifterOfEntry } from './lifterHistory';
import { groupBy } from './groupBy';
import { meetByName } from './meetData';
import { rosterDocs, sport80EntrantDocs } from './meetReads';
import { hasNoMemberId, memberIdNamesLifter, wordsOf } from './memberIds';
import { normalizeGender } from './normalize';
import type { BuilderEdit } from './scheduleBuilderOptions';
import { athleteKey } from './scheduleBuilderTypes';

export type ListedAthlete = Doc<'suppressed_athletes'>;

export type SuppressedAthlete = Omit<ListedAthlete, '_id' | '_creationTime' | 'unsureAthleteIds' | 'sweepDue'>;

export const athleteOf = ({ _id, _creationTime, unsureAthleteIds, sweepDue, ...athlete }: ListedAthlete): SuppressedAthlete => athlete;

export type Person = {
  name: string;
  athleteId?: string;
  memberId?: string;
  gender?: string;
  birthYear?: number;
  division?: string;
  date?: string;
};

export const suppressionNameKey = (name: string): string => wordsOf(name).join(' ');

export async function suppressedAthletes(ctx: QueryCtx): Promise<Doc<'suppressed_athletes'>[]> {
  return await readAll(ctx.db.query('suppressed_athletes'), SUPPRESSED_ATHLETES_MAX, 'suppressed athletes');
}

function hasFactsOfAnotherPerson(athlete: SuppressedAthlete, person: Person): boolean {
  if (athlete.gender !== undefined && person.gender && normalizeGender(person.gender) !== athlete.gender) return true;
  if (athlete.birthYear !== undefined && person.birthYear !== undefined && Math.abs(person.birthYear - athlete.birthYear) > BIRTH_YEAR_TOLERANCE) return true;
  return !fitsDivision({ age: person.division, date: person.date ?? '' }, { athleteId: '', gender: athlete.gender, birthYear: athlete.birthYear });
}

export type Standing = 'shown' | 'suppressed' | 'maybe-namesake';

export function standingBeside(athlete: SuppressedAthlete, person: Person, nameKey: string): Standing {
  if (person.athleteId !== undefined && athlete.athleteIds.includes(person.athleteId)) return 'suppressed';
  if (person.athleteId !== undefined && athlete.otherAthleteIds.includes(person.athleteId)) return 'shown';
  if (person.memberId !== undefined && athlete.memberIds.includes(person.memberId) && memberIdNamesLifter({ memberId: person.memberId, name: person.name }, athlete.nameKeys)) return 'suppressed';
  if (!athlete.nameKeys.includes(nameKey) || hasFactsOfAnotherPerson(athlete, person)) return 'shown';
  return person.athleteId === undefined && athlete.otherAthleteIds.length > 0 ? 'maybe-namesake' : 'suppressed';
}

export function standingOf(suppressed: readonly SuppressedAthlete[], person: Person): Standing {
  const nameKey = suppressionNameKey(person.name);
  const standings = suppressed.map((athlete) => standingBeside(athlete, person, nameKey));
  if (standings.includes('suppressed')) return 'suppressed';
  return standings.includes('maybe-namesake') ? 'maybe-namesake' : 'shown';
}

export const isSuppressed = (suppressed: readonly SuppressedAthlete[], person: Person): boolean => standingOf(suppressed, person) !== 'shown';

export function kept<Row>(rows: readonly Row[], stays: (row: Row) => boolean, what: string): Row[] {
  const staying = rows.filter(stays);
  if (staying.length < rows.length) console.warn(`${rows.length - staying.length} ${what} left out: on the athlete suppression list`);
  return staying;
}

type ResultRow = Pick<Doc<'lifting_results'>, 'name' | 'age' | 'date' | 'wchBirthYear'> & Partial<Pick<Doc<'lifting_results'>, 'lifterId' | 'soleLifterId'>>;

export const resultPerson = (row: ResultRow): Person => ({
  name: row.name,
  athleteId: row.lifterId ?? row.soleLifterId,
  birthYear: row.wchBirthYear,
  division: row.age,
  date: row.date,
});

type EntrantRow = Pick<Doc<'athletes'>, 'name' | 'memberId' | 'gender' | 'age'>;

export async function suppressedEntrants<Row extends EntrantRow>(ctx: QueryCtx, suppressed: readonly SuppressedAthlete[], meet: string, rows: readonly Row[]): Promise<Set<Row>> {
  const byRegistration = rows.filter((row) => isSuppressed(suppressed, { name: row.name, memberId: row.memberId, gender: row.gender }));
  if (byRegistration.length === 0) return new Set();
  const meetYear = Number((await meetByName(ctx, meet))?.startDate.slice(0, 4)) || undefined;
  const found = new Set<Row>();
  for (const row of byRegistration) {
    const athleteId = hasNoMemberId(row.memberId) ? null : await lifterOfEntry(ctx, row);
    const birthYear = meetYear === undefined ? undefined : meetYear - row.age;
    if (isSuppressed(suppressed, { name: row.name, memberId: row.memberId, gender: row.gender, athleteId: athleteId ?? undefined, birthYear })) found.add(row);
  }
  return found;
}

export async function withoutSuppressedEntrants<Row extends EntrantRow>(ctx: QueryCtx, meet: string, rows: readonly Row[]): Promise<Row[]> {
  const found = await suppressedEntrants(ctx, await suppressedAthletes(ctx), meet, rows);
  return kept(rows, (row) => !found.has(row), 'entrant(s)');
}

const divisionOfCategory = (ageCategory: string): string => ageCategory.replace(/^masters (\d+)/i, 'Masters ($1)').replace(/^u(\d+)$/i, 'under $1');

const HOLDER_FIELDS = ['snatchBy', 'cjBy', 'totalBy'] as const;

type RecordRow = Pick<Doc<'records'>, 'gender' | 'ageCategory' | (typeof HOLDER_FIELDS)[number]>;

export function suppressedHolders(suppressed: readonly SuppressedAthlete[], row: RecordRow): (typeof HOLDER_FIELDS)[number][] {
  return HOLDER_FIELDS.filter((field) => {
    const holder = row[field];
    return holder !== undefined && isSuppressed(suppressed, { name: holder.name, gender: row.gender, division: divisionOfCategory(row.ageCategory), date: holder.date });
  });
}

export async function withoutSuppressedHolders<Row extends RecordRow>(ctx: QueryCtx, rows: readonly Row[]): Promise<Row[]> {
  const suppressed = await suppressedAthletes(ctx);
  return rows.map((row) => ({ ...row, ...Object.fromEntries(suppressedHolders(suppressed, row).map((field) => [field, undefined])) }));
}

type RankingGroup = { gender?: string; ageCategory?: string };

export const rankingPerson = (name: string, { gender, ageCategory }: RankingGroup): Person => ({ name, gender, division: divisionOfCategory(ageCategory ?? '') });

export async function withoutSuppressedRankings<Row extends { name: string }>(ctx: QueryCtx, rows: readonly Row[], group: RankingGroup): Promise<Row[]> {
  const suppressed = await suppressedAthletes(ctx);
  return kept(rows, (row) => !isSuppressed(suppressed, rankingPerson(row.name, group)), 'international ranking(s)');
}

export function personOfKey(key: string): Person {
  const separator = key.indexOf('|');
  return { memberId: key.slice(0, separator), name: key.slice(separator + 1) };
}

async function isSuppressedMember(ctx: QueryCtx, suppressed: readonly SuppressedAthlete[], key: string): Promise<boolean> {
  const { name, memberId = '' } = personOfKey(key);
  const athleteId = hasNoMemberId(memberId) ? null : await lifterOfEntry(ctx, { name, memberId });
  return isSuppressed(suppressed, { name, memberId, athleteId: athleteId ?? undefined });
}

export function entrantReader(ctx: QueryCtx) {
  const read = async (meet: string) => groupBy([...(await rosterDocs(ctx, meet)), ...(await sport80EntrantDocs(ctx, meet))], athleteKey);
  const known = new Map<string, ReturnType<typeof read>>();
  return (meet: string) => {
    const entrants = known.get(meet) ?? read(meet);
    known.set(meet, entrants);
    return entrants;
  };
}

export async function shownEdits(ctx: QueryCtx, suppressed: readonly SuppressedAthlete[], meet: string, edits: readonly BuilderEdit[], entrantsOf = entrantReader(ctx)): Promise<BuilderEdit[]> {
  const keys = new Set(edits.flatMap((edit) => ('athlete' in edit && isSuppressed(suppressed, personOfKey(edit.athlete)) ? [edit.athlete] : [])));
  if (keys.size === 0) return [...edits];
  const entered = await entrantsOf(meet);
  const hidden = new Set<string>();
  for (const key of keys) {
    const rows = entered.get(key);
    const isHidden = rows ? (await suppressedEntrants(ctx, suppressed, meet, rows)).size === rows.length : await isSuppressedMember(ctx, suppressed, key);
    if (isHidden) hidden.add(key);
  }
  return edits.filter((edit) => !('athlete' in edit) || !hidden.has(edit.athlete));
}

export async function withoutSuppressedEdits(ctx: QueryCtx, meet: string, edits: readonly BuilderEdit[]): Promise<BuilderEdit[]> {
  return await shownEdits(ctx, await suppressedAthletes(ctx), meet, edits);
}
