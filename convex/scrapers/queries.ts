import { meetResultTitles } from '../lib/meetReads';
import { MEETS_MAX, MEMBER_REGISTRATIONS_MAX, RECORDS_MAX, readAll } from '../lib/boundedRead';
import { mapInBatches } from '../lib/concurrency';
import { v } from 'convex/values';
import { internalQuery, type QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { meetByName, oldestMeet } from '../lib/meetData';
import { isAnotherEvent } from '../lib/meetStatus';
import { isoDateOf } from '../lib/dates';
import { holderOfNumber } from '../lib/lifterHistory';
import { memberIdNamesLifter } from '../lib/memberIds';
import { DEFAULT_FEDERATION, federationOfRow } from '../lib/federations';
import { canonicalMeetDate, isMeetTimeZone } from '../lib/validation';
import { oneClockCountryZone, usTerritoryTimeZone } from './lib/countries';
import { usTimeZone } from './lib/states';

const isUsaw = (meet: Doc<'meets'>) => federationOfRow(meet.federation) === DEFAULT_FEDERATION;

async function sport80Meet(ctx: QueryCtx, sourceId: string): Promise<Doc<'meets'> | null> {
  const rows = await readAll(
    ctx.db
      .query('meets')
      .withIndex('by_source_id', (q) => q.eq('sourceId', sourceId)),
    MEETS_MAX,
    'meets',
  );
  return oldestMeet(rows.filter(isUsaw));
}

export const meetsForSync = internalQuery({
  args: { rows: v.array(v.object({ name: v.string(), sourceId: v.union(v.string(), v.null()) })), today: v.string() },
  handler: async (ctx, { rows, today }) => {
    const stored = [];
    for (const row of rows) {
      const bySource = row.sourceId ? await sport80Meet(ctx, row.sourceId) : null;
      const meet = bySource ?? (await meetByName(ctx, row.name));
      stored.push(meet ? { name: meet.name, status: meet.status, bySource: bySource !== null } : null);
    }
    const listed = new Set(rows.map((row) => row.sourceId));
    const unlisted = (
      await readAll(
        ctx.db
          .query('meets')
          .withIndex('by_status_and_start_date', (q) => q.eq('status', 'upcoming').gt('startDate', today)),
        MEETS_MAX,
        'meets',
      )
    )
      .filter((meet) => meet.sourceId !== undefined && !listed.has(meet.sourceId) && isUsaw(meet))
      .map((meet) => ({ name: meet.name, sourceId: meet.sourceId!, startDate: meet.startDate }));
    return { stored, unlisted };
  },
});

export const entriesMeet = internalQuery({
  args: { sourceId: v.string(), title: v.string() },
  handler: async (ctx, { sourceId, title }) => {
    const byName = async () => {
      const meet = await meetByName(ctx, title);
      return meet && !isAnotherEvent(meet, { name: title, sourceId, startDate: isoDateOf(Date.now()) }) ? meet : null;
    };
    const bySource = await sport80Meet(ctx, sourceId);
    const meet = bySource ?? (await byName());
    return meet ? { name: meet.name, status: meet.status, startDate: meet.startDate, endDate: meet.endDate, bySource: bySource !== null } : null;
  },
});

async function hasResultsUnder(ctx: QueryCtx, title: string): Promise<boolean> {
  return (
    (await ctx.db
      .query('lifting_results')
      .withIndex('by_meet', (q) => q.eq('meet', title))
      .first()) !== null
  );
}

async function missingResultsLink(ctx: QueryCtx, meet: Doc<'meets'>) {
  if (meet.status !== 'completed' || (await hasResultsUnder(ctx, meet.name))) return null;
  const roster = await ctx.db
    .query('athletes')
    .withIndex('by_meet', (q) => q.eq('meet', meet.name))
    .first();
  if (roster === null) return null;
  const linkedTitles = (await meetResultTitles(ctx, meet.name)).slice(1);
  for (const title of linkedTitles) if (await hasResultsUnder(ctx, title)) return null;
  return { name: meet.name, startDate: meet.startDate, endDate: meet.endDate, linkedTitles };
}

export const meetDataProblems = internalQuery({
  args: {},
  handler: async (ctx) => {
    const meets = await readAll(ctx.db.query('meets'), MEETS_MAX, 'meets');
    const badDates = [];
    const unknownZone = [];
    const zoneDiffers = [];
    const needsResultsLink = [];
    for (const meet of meets) {
      const unlinked = await missingResultsLink(ctx, meet);
      if (unlinked) needsResultsLink.push(unlinked);
      const { name, status, startDate, endDate, timeZone, venueCity, venueState } = meet;
      if (canonicalMeetDate(startDate) !== startDate || canonicalMeetDate(endDate) !== endDate) {
        badDates.push({ name, status, startDate, endDate });
      }
      if (!isMeetTimeZone(timeZone)) {
        unknownZone.push({ name, status, timeZone, venueCity, venueState });
        continue;
      }
      const derived = usTimeZone(venueState, venueCity) ?? usTerritoryTimeZone(venueState) ?? oneClockCountryZone(venueState);
      if (!meet.timeZoneLocked && derived !== null && derived !== timeZone) {
        zoneDiffers.push({ name, status, timeZone, derived, venueCity, venueState });
      }
    }
    return { badDates, unknownZone, zoneDiffers, needsResultsLink };
  },
});

const MEMBER_LOOKUP_BATCH = 250;

export const memberWsos = internalQuery({
  args: { memberIds: v.array(v.string()) },
  handler: async (ctx, { memberIds }): Promise<Record<string, string>> => {
    if (memberIds.length > 500) throw new Error('at most 500 memberIds per call');
    const ids = [...new Set(memberIds.filter((id) => /^\d+$/.test(id)))];
    const meetDates = new Map<string, Promise<string>>();
    const meetDate = (meet: string) => {
      if (!meetDates.has(meet)) meetDates.set(meet, meetByName(ctx, meet).then((row) => (row ? (canonicalMeetDate(row.startDate) ?? '') : '')));
      return meetDates.get(meet)!;
    };
    const wsos = await mapInBatches(ids, MEMBER_LOOKUP_BATCH, async (memberId) => {
      const holder = await holderOfNumber(ctx, memberId);
      const rows = await readAll(
        ctx.db.query('athletes').withIndex('by_memberId_and_wso', (q) => q.eq('memberId', memberId).gt('wso', '')),
        MEMBER_REGISTRATIONS_MAX,
        'registrations of one member naming a WSO',
      );
      let best: { wso: string; date: string; created: number } | null = null;
      for (const row of rows) {
        const wso = (row.wso ?? '').trim();
        const isStranger = holder !== null && !memberIdNamesLifter({ memberId, name: row.name }, holder.nameKeys);
        if (wso === '' || isStranger) continue;
        const date = await meetDate(row.meet);
        if (best === null || date > best.date || (date === best.date && row._creationTime > best.created)) best = { wso, date, created: row._creationTime };
      }
      return best?.wso ?? null;
    });
    const found: Record<string, string> = {};
    ids.forEach((memberId, index) => {
      const wso = wsos[index];
      if (wso) found[memberId] = wso;
    });
    return found;
  },
});

export const storedRecords = internalQuery({
  args: { recordType: v.string() },
  handler: async (ctx, { recordType }) =>
    (await readAll(ctx.db.query('records').withIndex('by_record_type', (q) => q.eq('recordType', recordType)), RECORDS_MAX, 'records')).map(
      ({ ageCategory, gender, weightClass, snatchRecord, cjRecord, totalRecord, snatchBy, cjBy, totalBy }) => ({
        ageCategory,
        gender,
        weightClass,
        snatchRecord,
        cjRecord,
        totalRecord,
        snatchBy,
        cjBy,
        totalBy,
      }),
    ),
});
