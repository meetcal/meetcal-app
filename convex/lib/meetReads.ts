import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { EVENT_RESULTS_MAX, MEET_RESULTS_MAX, MEET_RESULT_TITLES_MAX, MEET_ROSTER_MAX, MEET_SESSIONS_MAX, readAll } from './boundedRead';
import { isShownByDefault } from './federations';

export const TIMELINE_READ_BATCH = 250;
export const RANGE_RESERVE_FOR_MEET_READS = MEET_RESULT_TITLES_MAX + 100;
export const MAX_MEET_PARTICIPATION_DOCUMENTS = MEET_ROSTER_MAX + MEET_RESULT_TITLES_MAX + 2;

type Db = Pick<QueryCtx, 'db'>;

export async function rosterDocs({ db }: Db, meet: string): Promise<Doc<'athletes'>[]> {
  return await readAll(db.query('athletes').withIndex('by_meet', (q) => q.eq('meet', meet)), MEET_ROSTER_MAX, 'athletes of one meet');
}

export async function sessionRosterDocs({ db }: Db, meet: string, sessionNumber: number): Promise<Doc<'athletes'>[]> {
  return await readAll(db.query('athletes').withIndex('by_meet_and_session', (q) => q.eq('meet', meet).eq('sessionNumber', sessionNumber)), MEET_ROSTER_MAX, 'athletes of one session');
}

export async function sessionDocs({ db }: Db, meet: string): Promise<Doc<'session_schedule'>[]> {
  return await readAll(db.query('session_schedule').withIndex('by_meet', (q) => q.eq('meet', meet)), MEET_SESSIONS_MAX, 'sessions of one meet');
}

export async function sport80EntrantDocs({ db }: Db, meet: string): Promise<Doc<'sport80_entrants'>[]> {
  return await readAll(db.query('sport80_entrants').withIndex('by_meet', (q) => q.eq('meet', meet)), MEET_ROSTER_MAX, 'Sport80 entrants of one meet');
}

export function refuseMoreEntrantsThanARosterHolds(meet: string, entrants: number): void {
  if (entrants > MEET_ROSTER_MAX) throw new Error(`refusing ${meet}'s Sport80 list: ${entrants} entrants is more than ${MEET_ROSTER_MAX}`);
}

export async function eventResultDocs({ db }: Db, eventId: string): Promise<Doc<'lifting_results'>[]> {
  return await readAll(db.query('lifting_results').withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)), EVENT_RESULTS_MAX, 'results of one event');
}

export const linkedResultTitles = ({ db }: Db, meet: string) => db.query('meet_result_titles').withIndex('by_meet', (q) => q.eq('meet', meet));

export async function meetOfResultTitle({ db }: Db, title: string): Promise<string | null> {
  const link = await db
    .query('meet_result_titles')
    .withIndex('by_title', (q) => q.eq('title', title))
    .first();
  return link?.meet ?? null;
}

export function resultTitlesOf(meet: string, linked: readonly { title: string }[]): string[] {
  return [meet, ...linked.map((row) => row.title).filter((title) => title !== meet)];
}

export async function meetResultTitles(ctx: Db, meet: string): Promise<string[]> {
  return resultTitlesOf(meet, await readAll(linkedResultTitles(ctx, meet), MEET_RESULT_TITLES_MAX, 'results titles linked to one meet'));
}

export async function meetResultDocs(ctx: Db, meet: string): Promise<Doc<'lifting_results'>[]> {
  const titles = await meetResultTitles(ctx, meet);
  const groups = await Promise.all(titles.map((title) => readAll(ctx.db.query('lifting_results').withIndex('by_meet', (q) => q.eq('meet', title)), MEET_RESULTS_MAX, 'results of one meet')));
  return groups.flat().filter((row) => isShownByDefault(row.federation));
}
