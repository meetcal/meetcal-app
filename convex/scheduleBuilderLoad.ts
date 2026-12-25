'use node';

import { v } from 'convex/values';
import { action, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { apiError } from './lib/validation';
import { isMeetCalToken } from './lib/access';
import { LOAD_COOLDOWN_MS } from './scheduleBuilder';
import { errorMessage } from './lib/errors';
import { isAnotherEvent, type MeetStatus } from './lib/meetStatus';
import { fetchEntriesMeet, readEntries } from './scrapers/entries';
import { fetchWidgetPage } from './scrapers/meets';
import { canonicalEntriesUrl, entriesEventId, meetPageEventId } from './scrapers/parse/entries';
import { runBudget } from './scrapers/lib/budget';
import {
  isAdaptiveListing,
  parseAddress,
  parseDateRange,
  readAllWidgetPages,
  readWidgetPage,
  transformMeets,
  WIDGET_PAGE_SIZE,
  widgetPageUrl,
  type WidgetRow,
} from './scrapers/parse/meets';
import { SPORT80_SITES } from './lib/sport80Sites';
import { knownVenuePart } from './lib/venue';

const SPORT80_HOST = new URL(SPORT80_SITES.USAW.origin).host;
const NOT_UPCOMING = "Sport80 doesn't list this event as upcoming, so MeetCal can't add it";
const NO_ENTRY_LIST = "Sport80 doesn't show a public entry list for this meet yet";
export const LOAD_BUDGET_MS = 100_000;
export const SEARCH_BUDGET_MS = 30_000;
export const MIN_SEARCH_LENGTH = 3;
export const MAX_SEARCH_LENGTH = 80;
export const MAX_SEARCH_RESULTS = 20;
export const MAX_SEARCH_PAGES = 2;

type StoredMeet = { name: string; status: MeetStatus; startDate: string; endDate: string; bySource: boolean };

export type Sport80Link = { eventId: string; entriesUrl: string | null };

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

function pastedUrl(text: string): URL {
  const trimmed = text.trim();
  return new URL(HAS_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
}

export function sport80LinkOf(url: string): Sport80Link {
  let parsed: URL;
  try {
    parsed = pastedUrl(url);
  } catch {
    throw apiError(400, "paste the meet's Sport80 link, like https://usaweightlifting.sport80.com/public/events/12345, or its entries list");
  }
  if (parsed.hostname !== SPORT80_HOST) throw apiError(400, `the URL must be a ${SPORT80_HOST} meet page or entries list`);
  const eventId = meetPageEventId(parsed.pathname);
  if (eventId !== null) return { eventId, entriesUrl: null };
  try {
    return { eventId: entriesEventId(parsed.pathname), entriesUrl: canonicalEntriesUrl(parsed.pathname) };
  } catch {
    throw apiError(400, "that page is not a Sport80 meet page or entries list; open the meet on Sport80 and copy its URL from the address bar");
  }
}

type Sport80Read = <T>(work: Promise<T>) => Promise<T>;

function sport80Within(budgetMs: number, purpose: string): Sport80Read {
  const budget = runBudget({ budgetMs, hardStopMs: budgetMs });
  return async (work) => {
    try {
      return await budget.orStop(work);
    } catch (error) {
      if (budget.spent()) throw apiError(504, 'Sport80 is slow right now; try again in a minute');
      console.error(`scheduleBuilder ${purpose}: ${errorMessage(error)}`);
      throw apiError(502, 'Sport80 did not answer; try again in a minute');
    }
  };
}

export function listedMeetProblem(rows: readonly WidgetRow[], eventId: string): { row: WidgetRow } | { problem: string } {
  const row = rows.find((r) => r.id === eventId);
  if (!row) return { problem: NOT_UPCOMING };
  const { meets, undated } = transformMeets([row]);
  if (meets.length > 0) return { row };
  if (undated.length > 0) return { problem: "Sport80 hasn't set this meet's dates yet" };
  if (isAdaptiveListing(row.name)) return { problem: "MeetCal doesn't build schedules for adaptive events yet" };
  return { problem: "MeetCal couldn't read this meet's dates on Sport80" };
}

type Listing = () => Promise<WidgetRow[]>;

function upcomingListing(fromSport80: Sport80Read): Listing {
  let rows: Promise<WidgetRow[]> | null = null;
  return () => (rows ??= fromSport80(readAllWidgetPages((page) => fetchWidgetPage(widgetPageUrl('', page)))));
}

async function entriesUrlOf(link: Sport80Link, listing: Listing): Promise<string> {
  if (link.entriesUrl !== null) return link.entriesUrl;
  const listed = (await listing()).find((row) => row.id === link.eventId);
  if (!listed) throw apiError(422, NOT_UPCOMING);
  if (listed.entriesUrl === null) throw apiError(422, NO_ENTRY_LIST);
  return listed.entriesUrl;
}

async function storeMeet(ctx: ActionCtx, eventId: string, title: string, listing: Listing): Promise<StoredMeet> {
  const known: StoredMeet | null = await ctx.runQuery(internal.scrapers.queries.entriesMeet, { sourceId: eventId, title });
  if (known && (known.bySource || known.status !== 'completed')) return known;
  const listed = listedMeetProblem(await listing(), eventId);
  if ('problem' in listed) {
    if (known && listed.problem === NOT_UPCOMING) return known;
    throw apiError(422, listed.problem);
  }
  const { meets } = transformMeets([listed.row]);
  if (known && meets.every((event) => !isAnotherEvent(known, event))) return known;
  await ctx.runMutation(internal.ingest.upsertMeets, { rows: meets });
  const stored: StoredMeet | null = await ctx.runQuery(internal.scrapers.queries.entriesMeet, { sourceId: eventId, title });
  if (!stored) throw new Error(`scheduleBuilder load: event ${eventId} was stored but cannot be read back`);
  return stored;
}

type LoadAnswer = { meet: string; refreshed: boolean; checkedAt: number; nextCheckAt: number };

const loadAnswer = (meet: string, refreshed: boolean, checkedAt: number): LoadAnswer => ({ meet, refreshed, checkedAt, nextCheckAt: checkedAt + LOAD_COOLDOWN_MS });

async function clerkUserId(ctx: ActionCtx): Promise<string | undefined> {
  const identity = await ctx.auth.getUserIdentity();
  return identity && !isMeetCalToken(identity) ? identity.subject : undefined;
}

async function loadClaimed(ctx: ActionCtx, link: Sport80Link, claim: Id<'schedule_builder_loads'>): Promise<LoadAnswer> {
  const fromSport80 = sport80Within(LOAD_BUDGET_MS, 'load');
  const listing = upcomingListing(fromSport80);
  const entriesUrl = await entriesUrlOf(link, listing);
  const title = await fromSport80(fetchEntriesMeet(entriesUrl));
  const meet = await storeMeet(ctx, link.eventId, title, listing);
  if (meet.status === 'completed') throw apiError(409, 'this meet is over, so its schedule can no longer be built');
  await ctx.runMutation(internal.scrapers.entryTargets.addFromBuilder, { label: title, url: entriesUrl });
  const entries = await fromSport80(readEntries(ctx, entriesUrl, meet.name));
  if (entries.length > 0) {
    try {
      await ctx.runMutation(internal.ingest.upsertEntryAthletes, { meet: meet.name, rows: entries, complete: true });
    } catch (error) {
      console.error(`scheduleBuilder load (${meet.name}): ${errorMessage(error)}`);
      throw apiError(409, "the meet's entries changed more than MeetCal updates on its own; they'll be checked by hand. Try again later");
    }
    await ctx.runMutation(internal.ingest.recordSport80Entrants, { meet: meet.name, rows: entries });
  }
  const loadedAt: number = await ctx.runMutation(internal.scheduleBuilder.finishLoad, { claim, meet: meet.name });
  return loadAnswer(meet.name, true, loadedAt);
}

export const load = action({
  args: { url: v.string() },
  handler: async (ctx, { url }): Promise<LoadAnswer> => {
    const link = sport80LinkOf(url);
    const userId = await clerkUserId(ctx);
    const claimed: { recentMeet: string; loadedAt: number } | { claim: Id<'schedule_builder_loads'> } = await ctx.runMutation(internal.scheduleBuilder.claimLoad, { eventId: link.eventId, userId });
    if ('recentMeet' in claimed) return loadAnswer(claimed.recentMeet, false, claimed.loadedAt);
    return await loadClaimed(ctx, link, claimed.claim);
  },
});

export type MeetMatch = { eventId: string; name: string; startDate: string; endDate: string; place: string; entriesUrl: string | null };

export function searchQueryOf(query: string): string {
  const trimmed = query.trim();
  if (trimmed.length < MIN_SEARCH_LENGTH) throw apiError(400, `type at least ${MIN_SEARCH_LENGTH} characters of the meet's name`);
  if (trimmed.length > MAX_SEARCH_LENGTH) throw apiError(400, `a meet name is at most ${MAX_SEARCH_LENGTH} characters`, { max: MAX_SEARCH_LENGTH });
  return trimmed;
}

type ListedEvent = WidgetRow & { id: string };

const isListedEvent = (row: WidgetRow): row is ListedEvent => row.isEvent && row.id !== null;

function placeOf(address: string | null): string {
  const trimmed = address?.trim() ?? '';
  if (trimmed === '') return '';
  const { city, state } = parseAddress(trimmed);
  return [city, state].map(knownVenuePart).filter(Boolean).join(', ');
}

export function meetMatchOf(row: ListedEvent): MeetMatch {
  const dates = row.subtitle === null ? null : parseDateRange(row.subtitle);
  return {
    eventId: row.id,
    name: row.name,
    startDate: dates?.startDate ?? '',
    endDate: dates?.endDate ?? '',
    place: placeOf(row.address),
    entriesUrl: row.entriesUrl,
  };
}

export async function upcomingMatches(fetchPage: (page: number) => Promise<unknown>): Promise<{ results: MeetMatch[]; truncated: boolean }> {
  const matches: MeetMatch[] = [];
  let read = 0;
  let more = false;
  for (let page = 0; page < MAX_SEARCH_PAGES && matches.length <= MAX_SEARCH_RESULTS; page++) {
    const { total, rows } = readWidgetPage(await fetchPage(page));
    read += rows.length;
    matches.push(...rows.filter(isListedEvent).map(meetMatchOf));
    more = read < total && rows.length === WIDGET_PAGE_SIZE;
    if (!more) break;
  }
  return { results: matches.slice(0, MAX_SEARCH_RESULTS), truncated: matches.length > MAX_SEARCH_RESULTS || more };
}

export const search = action({
  args: { query: v.string() },
  handler: async (ctx, { query }): Promise<{ results: MeetMatch[]; truncated: boolean }> => {
    const name = searchQueryOf(query);
    await ctx.runMutation(internal.scheduleBuilder.claimSearch, { userId: await clerkUserId(ctx) });
    const fromSport80 = sport80Within(SEARCH_BUDGET_MS, 'search');
    return await fromSport80(upcomingMatches((page) => fetchWidgetPage(widgetPageUrl(name, page))));
  },
});
