import { listedInSource } from '../lib/results';
import { changedFields, itemAt, typedKeys } from '../lib/json';
import { MEETS_MAX, MEET_RESULTS_MAX, MEET_RESULT_TITLES_MAX, readAll } from '../lib/boundedRead';
import { v, type Infer } from 'convex/values';
import { internalMutation, type MutationCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { federationOfRow } from '../lib/federations';
import { disambiguatedMeetName, MAX_DISAMBIGUATED_NAMES, oldestMeet, type ZoneFormatters } from '../lib/meetData';
import { sameEditionDates, YEAR_NAMED } from '../lib/dates';
import { meetOfResultTitle } from '../lib/meetReads';
import { isAnotherEvent, matchNearest, meetStatusAt, nextMeetStatus, type DatedEvent, type ListedEvent, type MeetStatus } from '../lib/meetStatus';
import { normalizeName } from '../lib/names';
import { meetOfSource } from '../lib/sport80Meets';
import { isMeetTimeZone } from '../lib/validation';
import { knownVenuePart } from '../lib/venue';
import { type WriteHint, recordWrite } from './hints';
import { type UpsertOutcome } from './shared';

async function ownEventData(ctx: MutationCtx, meet: string): Promise<string[]> {
  const [roster, schedule, savedSessions] = await Promise.all([
    ctx.db
      .query('athletes')
      .withIndex('by_meet', (q) => q.eq('meet', meet))
      .first(),
    ctx.db
      .query('session_schedule')
      .withIndex('by_meet', (q) => q.eq('meet', meet))
      .first(),
    ctx.db
      .query('saved_sessions')
      .withIndex('by_meet', (q) => q.eq('meet', meet))
      .first(),
  ]);
  const found: [unknown, string][] = [
    [roster, 'a roster'],
    [schedule, 'a schedule'],
    [savedSessions, 'saved sessions'],
  ];
  return found.filter(([row]) => row !== null).map(([, label]) => label);
}

async function refuseUnlinkableTitle(ctx: MutationCtx, meet: string, title: string): Promise<void> {
  const other = (
    await readAll(
      ctx.db
        .query('meet_result_titles')
        .withIndex('by_title', (q) => q.eq('title', title)),
      MEET_RESULT_TITLES_MAX,
      'results titles linked to one meet',
    )
  ).find((link) => link.meet !== meet);
  if (other) throw new Error(`${JSON.stringify(title)} is already linked to ${JSON.stringify(other.meet)}`);
  const titleHasTitles = await ctx.db
    .query('meet_result_titles')
    .withIndex('by_meet', (q) => q.eq('meet', title))
    .first();
  if (titleHasTitles) throw new Error(`${JSON.stringify(title)} has results titles of its own; unlink them first`);
  if ((await ctx.db.query('meets').withIndex('by_name', (q) => q.eq('name', title)).first()) === null) return;
  const eventData = await ownEventData(ctx, title);
  if (eventData.length > 0) throw new Error(`${JSON.stringify(title)} is a meet of its own (${eventData.join(', ')}), not a results title`);
}

export const setMeetResultTitles = internalMutation({
  args: { meet: v.string(), titles: v.array(v.string()) },
  handler: async (ctx, { meet, titles }) => {
    const meetRow = await ctx.db
      .query('meets')
      .withIndex('by_name', (q) => q.eq('name', meet))
      .first();
    if (!meetRow) throw new Error(`no meet named ${JSON.stringify(meet)}`);
    const wanted = [...new Set(titles.map((title) => title.trim()))];
    if (wanted.some((title) => title === '' || title === meet)) throw new Error("a results title must be non-empty and not the meet's own name");
    const parent = wanted.length > 0 ? await meetOfResultTitle(ctx, meet) : null;
    if (parent !== null) throw new Error(`${JSON.stringify(meet)} is a results title of ${JSON.stringify(parent)}, so it cannot have results titles of its own`);
    for (const title of wanted) await refuseUnlinkableTitle(ctx, meet, title);
    const existing = await readAll(
      ctx.db
        .query('meet_result_titles')
        .withIndex('by_meet', (q) => q.eq('meet', meet)),
      MEET_RESULT_TITLES_MAX,
      'results titles linked to one meet',
    );
    for (const link of existing) await ctx.db.delete(link._id);
    for (const title of wanted) await ctx.db.insert('meet_result_titles', { meet, title });
    await recordWrite(ctx, 'lifting_results', [{ kind: 'meet', key: meet }]);
    return { meet, titles: wanted, results: await resultCounts(ctx, wanted) };
  },
});

async function resultCounts(ctx: MutationCtx, titles: readonly string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const title of titles) {
    const rows = await readAll(
      ctx.db
        .query('lifting_results')
        .withIndex('by_meet', (q) => q.eq('meet', title)),
      MEET_RESULTS_MAX,
      'results of one meet',
    );
    counts[title] = rows.filter(listedInSource).length;
  }
  return counts;
}

const scrapedMeet = v.object({
  name: v.string(),
  sourceId: v.optional(v.string()),
  venueName: v.optional(v.string()),
  venueStreet: v.optional(v.string()),
  venueCity: v.optional(v.string()),
  venueState: v.optional(v.string()),
  venueZip: v.optional(v.string()),
  timeZone: v.optional(v.string()),
  startDate: v.string(),
  endDate: v.string(),
  status: v.union(v.literal('upcoming'), v.literal('ongoing'), v.literal('completed')),
  federation: v.optional(v.string()),
});

const UNKNOWN_TIME_ZONE = '';

const NO_VENUE = { venueStreet: '', venueCity: 'Unknown', venueState: 'Unknown', venueZip: 'Unknown' };

type ScrapedMeetRow = Infer<typeof scrapedMeet>;

export function scrapedMeetValues(row: ScrapedMeetRow, existing: Pick<Doc<'meets'>, 'timeZoneLocked'> | null) {
  const { timeZone, sourceId: _sourceId, ...rest } = row;
  const scrapedZone = timeZone?.trim() ? timeZone : undefined;
  const values: Omit<ScrapedMeetRow, 'timeZone' | 'sourceId'> & { federation: string; timeZone?: string } = {
    ...rest,
    federation: federationOfRow(row.federation),
  };
  if (!existing) values.timeZone = scrapedZone ?? UNKNOWN_TIME_ZONE;
  else if (scrapedZone !== undefined && !existing.timeZoneLocked) values.timeZone = scrapedZone;
  return values;
}

const titleOf = (meet: Pick<Doc<'meets'>, 'name' | 'sourceName'>) => meet.sourceName ?? meet.name;

type NameUse = { taken: boolean; freeName: string | null };

async function namesakesOf(ctx: MutationCtx, event: ListedEvent, federation: string): Promise<NameUse & { namesakes: Doc<'meets'>[] }> {
  const named = (candidate: string) =>
    readAll(
      ctx.db
        .query('meets')
        .withIndex('by_name', (q) => q.eq('name', candidate)),
      MEETS_MAX,
      'meets',
    );
  const { name } = event;
  const isOwn = (meet: Doc<'meets'>) => federationOfRow(meet.federation) === federation && !isAnotherEvent(meet, event);
  const plain = await named(name);
  const namesakes = plain.filter((meet) => isOwn(meet) && titleOf(meet) === name);
  let freeName: string | null = null;
  for (let attempt = 1; attempt <= MAX_DISAMBIGUATED_NAMES && freeName === null; attempt++) {
    const candidate = disambiguatedMeetName(name, federation, attempt);
    const rows = await named(candidate);
    namesakes.push(...rows.filter((meet) => isOwn(meet) && meet.sourceName === name));
    if (rows.length === 0) freeName = candidate;
  }
  return { namesakes, taken: plain.length > 0, freeName };
}

function newMeetName(name: string, federation: string, { taken, freeName }: NameUse): string {
  if (!taken) return name;
  if (freeName === null) throw new Error(`no free name for the ${federation} meet ${JSON.stringify(name)}: ${MAX_DISAMBIGUATED_NAMES} disambiguated names are taken`);
  return freeName;
}

export const upsertMeets = internalMutation({
  args: { rows: v.array(scrapedMeet) },
  handler: async (ctx, { rows }): Promise<UpsertOutcome[]> => {
    const outcomes: UpsertOutcome[] = [];
    const hints: WriteHint[] = [];
    const now = Date.now();
    const formatters: ZoneFormatters = new Map();
    for (const row of rows) {
      const federation = federationOfRow(row.federation);
      const bySource = row.sourceId ? await meetOfSource(ctx, row.sourceId, federation) : null;
      const lookup = await namesakesOf(ctx, row, federation);
      const existing = bySource ?? itemAt(matchNearest([{ event: row, namesakes: lookup.namesakes }], now), 0);
      const name = existing?.name ?? newMeetName(row.name, federation, lookup);
      const scraped = scrapedMeetValues(row, existing);
      const timeZone = scraped.timeZone ?? existing?.timeZone;
      const values = { ...scraped, name, status: nextMeetStatus(existing?.status, meetStatusAt({ ...row, timeZone }, now, formatters)) };
      if (!existing) {
        await ctx.db.insert('meets', {
          venueName: row.name,
          ...NO_VENUE,
          ...values,
          timeZone: values.timeZone ?? UNKNOWN_TIME_ZONE,
          ...(name !== row.name ? { sourceName: row.name } : {}),
          ...(row.sourceId ? { sourceId: row.sourceId } : {}),
          updatedAt: now,
        });
        if (name !== row.name) console.warn(`upsertMeets: another meet is named ${JSON.stringify(row.name)}; stored this ${federation} meet as ${JSON.stringify(name)}`);
        outcomes.push({ wasInsert: true, wasChanged: true, ...(name !== row.name ? { storedAs: name } : {}) });
        hints.push({ kind: 'meet', key: name });
        continue;
      }
      const before = existing.sourceName ?? existing.name;
      const sourceName = row.name === name ? undefined : row.name;
      const changed = typedKeys(values).some((key) => existing[key] !== values[key]) || existing.sourceName !== sourceName;
      const sourceId = row.sourceId ? { sourceId: row.sourceId } : {};
      if (changed) {
        await ctx.db.patch(existing._id, { ...values, sourceName, ...sourceId, updatedAt: now });
        hints.push({ kind: 'meet', key: name });
      } else if (row.sourceId && existing.sourceId !== row.sourceId) {
        await ctx.db.patch(existing._id, sourceId);
      }
      if (row.name !== before) console.warn(`upsertMeets: the source retitled ${JSON.stringify(before)} to ${JSON.stringify(row.name)}; kept as ${JSON.stringify(name)}`);
      outcomes.push({
        wasInsert: false,
        wasChanged: changed,
        ...(name !== row.name ? { storedAs: name } : {}),
        ...(row.name !== before ? { retitledFrom: before } : {}),
      });
    }
    if (hints.length) await recordWrite(ctx, 'meets', hints);
    return outcomes;
  },
});

export const setMeetTimeZone = internalMutation({
  args: { name: v.string(), timeZone: v.string(), locked: v.optional(v.boolean()) },
  handler: async (ctx, { name, timeZone, locked }) => {
    if (!isMeetTimeZone(timeZone)) {
      throw new Error(`not an IANA time zone: ${JSON.stringify(timeZone)} (spell it as the database does, e.g. "America/Chicago" or "Asia/Tokyo")`);
    }
    const meet = await ctx.db
      .query('meets')
      .withIndex('by_name', (q) => q.eq('name', name))
      .first();
    if (!meet) throw new Error(`no meet named ${JSON.stringify(name)}`);
    const timeZoneLocked = locked ?? true;
    if (meet.timeZone === timeZone && (meet.timeZoneLocked ?? false) === timeZoneLocked) return { changed: false };
    await ctx.db.patch(meet._id, { timeZone, timeZoneLocked, updatedAt: Date.now() });
    await recordWrite(ctx, 'meets', [{ kind: 'meet', key: name }]);
    return { changed: true };
  },
});

export const setMeetSourceId = internalMutation({
  args: { name: v.string(), sourceId: v.string() },
  handler: async (ctx, { name, sourceId }) => {
    if (!/^\d+$/.test(sourceId)) throw new Error(`not a Sport80 event id: ${JSON.stringify(sourceId)}`);
    const meet = oldestMeet(
      await readAll(
        ctx.db
          .query('meets')
          .withIndex('by_name', (q) => q.eq('name', name)),
        MEETS_MAX,
        'meets',
      ),
    );
    if (!meet) throw new Error(`no meet named ${JSON.stringify(name)}`);
    const holder = await meetOfSource(ctx, sourceId, federationOfRow(meet.federation));
    if (holder && holder._id !== meet._id) throw new Error(`event ${sourceId} is already the meet ${JSON.stringify(holder.name)}`);
    if (meet.sourceId === sourceId) return { changed: false };
    await ctx.db.patch(meet._id, { sourceId });
    return { changed: true };
  },
});

export const setMeetStatus = internalMutation({
  args: { name: v.string(), status: v.union(v.literal('upcoming'), v.literal('ongoing'), v.literal('completed')) },
  handler: async (ctx, { name, status }) => {
    const meet = await ctx.db
      .query('meets')
      .withIndex('by_name', (q) => q.eq('name', name))
      .first();
    if (!meet) throw new Error(`no meet named ${JSON.stringify(name)}`);
    if (meet.status === status) return { changed: false };
    await ctx.db.patch(meet._id, { status, updatedAt: Date.now() });
    await recordWrite(ctx, 'meets', [{ kind: 'meet', key: name }]);
    return { changed: true };
  },
});

const isSameTitle = (a: string, b: string) => normalizeName(a) === normalizeName(b);

type UndatedEvent = { name: string; year?: number };

const isInYearOf = ({ year }: UndatedEvent, date: string) => year === undefined || date.startsWith(`${year}-`);

function isMeetOfUndated(meet: Doc<'meets'>, undated: readonly UndatedEvent[], dated: readonly DatedEvent[]): boolean {
  return undated.some((listed) => {
    const { name } = listed;
    const isInYear = (date: string) => isInYearOf(listed, date);
    const isOwnMeetOf = (event: DatedEvent) => !isInYear(meet.startDate) || (isInYear(event.startDate) && sameEditionDates(meet.startDate, event.startDate));
    return isSameTitle(titleOf(meet), name) && !dated.some((event) => isSameTitle(event.name, name) && isOwnMeetOf(event));
  });
}

const withTitleYear = ({ name, year = Number(YEAR_NAMED.exec(name)?.[0]) || undefined }: UndatedEvent): UndatedEvent => ({ name, year });

type UndatedTitle = { event: UndatedEvent; meets: Doc<'meets'>[] };

async function undatedTitles(ctx: MutationCtx, undated: readonly UndatedEvent[], stored: readonly Doc<'meets'>[]): Promise<UndatedTitle[]> {
  const titles: UndatedTitle[] = [];
  for (const event of undated.map(withTitleYear)) {
    const { namesakes } = await namesakesOf(ctx, { name: event.name, startDate: '' }, 'USAMW');
    titles.push({ event, meets: [...stored, ...namesakes].filter((meet) => isSameTitle(titleOf(meet), event.name)) });
  }
  return titles;
}

function mayBeMeetOf({ event, meets }: UndatedTitle, meet: Doc<'meets'>, dated: readonly DatedEvent[], claimed: ReadonlySet<Doc<'meets'>['_id']>): boolean {
  if (!isInYearOf(event, meet.startDate)) return false;
  if (dated.some(({ name, startDate }) => isSameTitle(name, event.name) && sameEditionDates(startDate, meet.startDate))) return false;
  const isEventsOwn = (own: Doc<'meets'>) => isInYearOf(event, own.startDate) && (YEAR_NAMED.test(event.name) || sameEditionDates(own.startDate, meet.startDate));
  return !meets.some((own) => !claimed.has(own._id) && isEventsOwn(own));
}

const sharesDays = (meet: Doc<'meets'>, event: DatedEvent) => meet.startDate <= event.endDate && meet.endDate >= event.startDate;

type LocatedEvent = DatedEvent & { venueCity: string; venueState: string };

const isSamePlace = (stored: string, listed: string) => knownVenuePart(listed) !== '' && normalizeName(stored) === normalizeName(listed);
const sharesDaysAndCity = (meet: Doc<'meets'>, event: LocatedEvent) => sharesDays(meet, event) && isSamePlace(meet.venueCity, event.venueCity);
const mayShareDaysAndCity = (meet: Doc<'meets'>, event: LocatedEvent) => sharesDays(meet, event) && (knownVenuePart(event.venueCity) === '' || isSamePlace(meet.venueCity, event.venueCity));
const isHeldAs = (meet: Doc<'meets'>, event: LocatedEvent) =>
  meet.startDate === event.startDate && meet.endDate === event.endDate && isSamePlace(meet.venueCity, event.venueCity) && isSamePlace(meet.venueState, event.venueState);

const onlyOne = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

export const syncUsamwEvents = internalMutation({
  args: {
    events: v.array(v.object({ name: v.string(), startDate: v.string(), endDate: v.string(), venueName: v.string(), venueCity: v.string(), venueState: v.string(), timeZone: v.optional(v.string()) })),
    undated: v.optional(v.array(v.object({ name: v.string(), year: v.optional(v.number()) }))),
  },
  handler: async (ctx, { events, undated = [] }) => {
    const now = Date.now();
    const formatters: ZoneFormatters = new Map();
    const hints: WriteHint[] = [];
    const result = {
      inserted: [] as string[],
      updated: [] as string[],
      unchanged: [] as string[],
      ambiguous: [] as string[],
      renamed: [] as string[],
      ambiguousEvents: [] as { event: string; meets: string[] }[],
      renamedEvents: [] as { event: string; storedAs: string }[],
    };
    const earliest = events.reduce((min, e) => (e.startDate < min ? e.startDate : min), '9999-12-31');
    const stored = (
      await readAll(
        ctx.db
          .query('meets')
          .withIndex('by_end_date', (q) => q.gte('endDate', earliest)),
        MEETS_MAX,
        'meets',
      )
    ).filter((meet) => federationOfRow(meet.federation) === 'USAMW');
    const usamw = stored.filter((meet) => !isMeetOfUndated(meet, undated, events));
    const misprinted = await undatedTitles(ctx, undated, stored);
    const listings: { event: DatedEvent; namesakes: Doc<'meets'>[] }[] = [];
    for (const event of events) {
      const namesakes = (await namesakesOf(ctx, event, 'USAMW')).namesakes.filter((meet) => !isMeetOfUndated(meet, undated, events));
      const spelledAnotherWay = usamw.filter((meet) => isSameTitle(titleOf(meet), event.name) && !isAnotherEvent(meet, event));
      listings.push({ event, namesakes: [...namesakes, ...spelledAnotherWay] });
    }
    const byName = matchNearest(listings, now);
    const claimed = new Set(byName.flatMap((meet) => (meet === null ? [] : [meet._id])));
    const untitled = events.filter((_, i) => itemAt(byName, i) === null);
    const unclaimed = usamw.filter((meet) => !claimed.has(meet._id));
    const isMisprintedEvents = (meet: Doc<'meets'>) => misprinted.some((title) => mayBeMeetOf(title, meet, events, claimed));
    const byDaysAndCity = new Map<DatedEvent, Doc<'meets'>>();
    for (const event of untitled) {
      const meet = onlyOne(unclaimed.filter((held) => sharesDaysAndCity(held, event)));
      const isOnlyEventThere = meet !== undefined && untitled.every((other) => other === event || !mayShareDaysAndCity(meet, other));
      if (isOnlyEventThere && isHeldAs(meet, event) && !isMisprintedEvents(meet)) byDaysAndCity.set(event, meet);
    }
    const unmatched = untitled.filter((event) => !byDaysAndCity.has(event));
    for (const meet of byDaysAndCity.values()) claimed.add(meet._id);
    for (const [i, event] of events.entries()) {
      let match = itemAt(byName, i) ?? byDaysAndCity.get(event);
      if (!match) {
        const overlapping = usamw.filter((meet) => !claimed.has(meet._id) && sharesDays(meet, event));
        const mayBeAnotherEvents = overlapping.some((meet) => isMisprintedEvents(meet) || unmatched.some((other) => other !== event && sharesDays(meet, other)));
        if (overlapping.length > 1 || mayBeAnotherEvents) {
          result.ambiguous.push(`${event.name}: ${overlapping.map((meet) => meet.name).join(' / ')}`);
          result.ambiguousEvents.push({ event: event.name, meets: overlapping.map((meet) => meet.name) });
          continue;
        }
        match = overlapping[0];
        if (match) claimed.add(match._id);
      }
      if (!match) {
        const name = newMeetName(event.name, 'USAMW', await namesakesOf(ctx, event, 'USAMW'));
        await ctx.db.insert('meets', {
          ...event,
          timeZone: event.timeZone?.trim() ? event.timeZone : UNKNOWN_TIME_ZONE,
          name,
          ...(name !== event.name ? { sourceName: event.name } : {}),
          venueStreet: 'TBD',
          venueZip: 'TBD',
          status: meetStatusAt(event, now, formatters),
          federation: 'USAMW',
          updatedAt: now,
        });
        hints.push({ kind: 'meet', key: name });
        result.inserted.push(name);
        if (name !== event.name) {
          result.renamed.push(name);
          result.renamedEvents.push({ event: event.name, storedAs: name });
        }
        continue;
      }
      const site: Partial<Doc<'meets'>> = { startDate: event.startDate, endDate: event.endDate };
      for (const field of ['venueName', 'venueCity', 'venueState'] as const) {
        const known = knownVenuePart(event[field]);
        if (known) site[field] = known;
      }
      if (site.venueState && !match.timeZoneLocked) {
        if (event.timeZone?.trim()) site.timeZone = event.timeZone;
        else if (site.venueState !== match.venueState) site.timeZone = UNKNOWN_TIME_ZONE;
      }
      if (site.venueCity && site.venueCity !== match.venueCity) {
        site.venueStreet = 'TBD';
        site.venueZip = 'TBD';
        site.venueName ??= 'TBD';
      }
      site.status = nextMeetStatus(match.status, meetStatusAt({ ...match, ...site }, now, formatters));
      const patch = changedFields(site, match);
      if (Object.keys(patch).length === 0) {
        result.unchanged.push(match.name);
        continue;
      }
      await ctx.db.patch(match._id, { ...patch, updatedAt: now });
      hints.push({ kind: 'meet', key: match.name });
      result.updated.push(`${match.name} (${typedKeys(patch).map((key) => `${key} ${match[key] ?? ''} -> ${patch[key]}`).join(', ')})`);
    }
    if (hints.length) await recordWrite(ctx, 'meets', hints);
    return result;
  },
});

export const updateMeetStatuses = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const formatters: ZoneFormatters = new Map();
    const hints: WriteHint[] = [];
    const meets: Doc<'meets'>[] = [];
    for (const status of ['upcoming', 'ongoing'] as const) {
      meets.push(
        ...(await readAll(
          ctx.db
            .query('meets')
            .withIndex('by_status_and_start_date', (q) => q.eq('status', status)),
          MEETS_MAX,
          'meets',
        )),
      );
    }
    const counts: Record<MeetStatus, number> = { upcoming: 0, ongoing: 0, completed: 0 };
    for (const meet of meets) {
      const status = meetStatusAt(meet, now, formatters);
      if (status === meet.status) continue;
      await ctx.db.patch(meet._id, { status, updatedAt: now });
      hints.push({ kind: 'meet', key: meet.name });
      counts[status] += 1;
    }
    if (hints.length > 0) await recordWrite(ctx, 'meets', hints);
    console.log(`Meet statuses: ${counts.completed} completed, ${counts.ongoing} ongoing, ${counts.upcoming} upcoming again.`);
    return hints.length;
  },
});
