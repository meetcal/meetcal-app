'use node';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { v } from 'convex/values';
import { action, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { apiError } from './lib/validation';
import { isMeetCalToken } from './lib/access';
import { LOAD_COOLDOWN_MS } from './scheduleBuilder';
import { attempting, computing, runHandler } from './lib/effects';
import { isAnotherEvent, type MeetStatus } from './lib/meetStatus';
import { entriesTitle, knownEntries } from './scrapers/entries';
import { fetchJson, requested } from './scrapers/lib/http';
import { canonicalEntriesUrl, entriesEventId, meetPageEventId, type Entry } from './scrapers/parse/entries';
import { OutOfTime, runBudget } from './scrapers/lib/budget';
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

type Refusal = ReturnType<typeof apiError>;
type Sport80Read = <A>(work: Effect.Effect<A, { readonly message: string }>) => Effect.Effect<A, Refusal>;

function sport80Within(budgetMs: number, purpose: string): Sport80Read {
  const budget = runBudget({ budgetMs, hardStopMs: budgetMs });
  const refusalFor = (failure: { readonly message: string }): Refusal => {
    if (failure instanceof OutOfTime || budget.spent()) return apiError(504, 'Sport80 is slow right now; try again in a minute');
    console.error(`scheduleBuilder ${purpose}: ${failure.message}`);
    return apiError(502, 'Sport80 did not answer; try again in a minute');
  };
  return (work) => budget.beforeHardStop(work).pipe(Effect.mapError(refusalFor));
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

class StoredMeetMissing extends Data.TaggedError('StoredMeetMissing')<{ message: string }> {
  override readonly name = 'Error';
}

type Listing = Effect.Effect<WidgetRow[], Refusal>;

const upcomingListing = (fromSport80: Sport80Read): Effect.Effect<Listing> =>
  Effect.cached(fromSport80(requested((signal) => readAllWidgetPages((page) => fetchJson(widgetPageUrl('', page), { signal })))));

const entriesUrlOf = Effect.fnUntraced(function* (link: Sport80Link, listing: Listing) {
  if (link.entriesUrl !== null) return link.entriesUrl;
  const listed = (yield* listing).find((row) => row.id === link.eventId);
  if (!listed) return yield* Effect.fail(apiError(422, NOT_UPCOMING));
  if (listed.entriesUrl === null) return yield* Effect.fail(apiError(422, NO_ENTRY_LIST));
  return listed.entriesUrl;
});

const storeMeet = Effect.fnUntraced(function* (ctx: ActionCtx, eventId: string, title: string, listing: Listing) {
  const readStored = attempting((): Promise<StoredMeet | null> => ctx.runQuery(internal.scrapers.queries.entriesMeet, { sourceId: eventId, title }));
  const known = yield* readStored;
  if (known && (known.bySource || known.status !== 'completed')) return known;
  const rows = yield* listing;
  const listed = listedMeetProblem(rows, eventId);
  if ('problem' in listed) {
    if (known && listed.problem === NOT_UPCOMING) return known;
    return yield* Effect.fail(apiError(422, listed.problem));
  }
  const { meets } = transformMeets([listed.row]);
  if (known && meets.every((event) => !isAnotherEvent(known, event))) return known;
  yield* attempting(() => ctx.runMutation(internal.ingest.upsertMeets, { rows: meets }));
  const stored = yield* readStored;
  if (!stored) return yield* new StoredMeetMissing({ message: `scheduleBuilder load: event ${eventId} was stored but cannot be read back` });
  return stored;
});

type LoadAnswer = { meet: string; refreshed: boolean; checkedAt: number; nextCheckAt: number };

const loadAnswer = (meet: string, refreshed: boolean, checkedAt: number): LoadAnswer => ({ meet, refreshed, checkedAt, nextCheckAt: checkedAt + LOAD_COOLDOWN_MS });

const clerkUserId = Effect.fnUntraced(function* (ctx: ActionCtx) {
  const identity = yield* attempting(() => ctx.auth.getUserIdentity());
  return identity && !isMeetCalToken(identity) ? identity.subject : undefined;
});

const storeEntries = Effect.fnUntraced(function* (ctx: ActionCtx, meet: string, rows: Entry[]) {
  yield* attempting(() => ctx.runMutation(internal.ingest.upsertEntryAthletes, { meet, rows, complete: true })).pipe(
    Effect.mapError(({ message }) => {
      console.error(`scheduleBuilder load (${meet}): ${message}`);
      return apiError(409, "the meet's entries changed more than MeetCal updates on its own; they'll be checked by hand. Try again later");
    }),
  );
  yield* attempting(() => ctx.runMutation(internal.ingest.recordSport80Entrants, { meet, rows }));
});

const loadClaimed = Effect.fnUntraced(function* (ctx: ActionCtx, link: Sport80Link, claim: Id<'schedule_builder_loads'>) {
  const fromSport80 = sport80Within(LOAD_BUDGET_MS, 'load');
  const listing = yield* upcomingListing(fromSport80);
  const entriesUrl = yield* entriesUrlOf(link, listing);
  const title = yield* fromSport80(entriesTitle(entriesUrl, 'none'));
  const meet = yield* storeMeet(ctx, link.eventId, title, listing);
  if (meet.status === 'completed') return yield* Effect.fail(apiError(409, 'this meet is over, so its schedule can no longer be built'));
  yield* attempting(() => ctx.runMutation(internal.scrapers.entryTargets.addFromBuilder, { label: title, url: entriesUrl }));
  const entries = yield* fromSport80(knownEntries(ctx, entriesUrl, meet.name, 'none'));
  if (entries.length > 0) yield* storeEntries(ctx, meet.name, entries);
  const loadedAt = yield* attempting((): Promise<number> => ctx.runMutation(internal.scheduleBuilder.finishLoad, { claim, meet: meet.name }));
  return loadAnswer(meet.name, true, loadedAt);
});

type Claimed = { recentMeet: string; loadedAt: number } | { claim: Id<'schedule_builder_loads'> };

const loadMeet = Effect.fnUntraced(function* (ctx: ActionCtx, url: string) {
  const link = yield* computing(() => sport80LinkOf(url));
  const userId = yield* clerkUserId(ctx);
  const claimed = yield* attempting((): Promise<Claimed> => ctx.runMutation(internal.scheduleBuilder.claimLoad, { eventId: link.eventId, userId }));
  if ('recentMeet' in claimed) return loadAnswer(claimed.recentMeet, false, claimed.loadedAt);
  return yield* loadClaimed(ctx, link, claimed.claim);
});

export const load = action({
  args: { url: v.string() },
  handler: (ctx, { url }): Promise<LoadAnswer> => runHandler(loadMeet(ctx, url)),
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

type SearchAnswer = { results: MeetMatch[]; truncated: boolean };

const upcomingMatches = Effect.fnUntraced(function* (name: string) {
  const matches: MeetMatch[] = [];
  let read = 0;
  let more = false;
  for (let page = 0; page < MAX_SEARCH_PAGES && matches.length <= MAX_SEARCH_RESULTS; page++) {
    const answer = yield* requested((signal) => fetchJson(widgetPageUrl(name, page), { signal }));
    const { total, rows } = yield* computing(() => readWidgetPage(answer));
    read += rows.length;
    matches.push(...(yield* computing(() => rows.filter(isListedEvent).map(meetMatchOf))));
    more = read < total && rows.length === WIDGET_PAGE_SIZE;
    if (!more) break;
  }
  return { results: matches.slice(0, MAX_SEARCH_RESULTS), truncated: matches.length > MAX_SEARCH_RESULTS || more };
});

const searchMeets = Effect.fnUntraced(function* (ctx: ActionCtx, query: string) {
  const name = yield* computing(() => searchQueryOf(query));
  const userId = yield* clerkUserId(ctx);
  yield* attempting(() => ctx.runMutation(internal.scheduleBuilder.claimSearch, { userId }));
  return yield* sport80Within(SEARCH_BUDGET_MS, 'search')(upcomingMatches(name));
});

export const search = action({
  args: { query: v.string() },
  handler: (ctx, { query }): Promise<SearchAnswer> => runHandler(searchMeets(ctx, query)),
});
