import { MEETS_MAX, MEET_ROSTER_MAX, RECORDS_MAX, readAll } from '../lib/boundedRead';
import { mapInBatches } from '../lib/concurrency';
import { v } from 'convex/values';
import { internalQuery, type QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { meetByName, meetResultTitles, oldestMeet } from '../lib/meetData';
import { hasNoMemberId } from '../lib/memberIds';
import { normalizeName } from '../lib/names';
import { normalizeFederation } from '../lib/normalize';
import { canonicalMeetDate, isMeetTimeZone } from '../lib/validation';
import { oneClockCountryZone, usTerritoryTimeZone } from './lib/countries';
import { usTimeZone } from './lib/states';

const isUsaw = (meet: Doc<'meets'>) => normalizeFederation(meet.federation ?? 'USAW') === 'USAW';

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
      return meet && (meet.sourceId === undefined || meet.sourceId === sourceId) ? meet : null;
    };
    const meet = (await sport80Meet(ctx, sourceId)) ?? (await byName());
    return meet ? { name: meet.name, status: meet.status, endDate: meet.endDate } : null;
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

const TRUNCATED_NAMES_PAGE_SIZE = 20;

export const truncatedEntryNames = internalQuery({
  args: { cursor: v.optional(v.union(v.string(), v.null())), numItems: v.optional(v.number()) },
  handler: async (ctx, { cursor, numItems }) => {
    const pageSize = Math.min(Math.max(1, Math.floor(numItems ?? TRUNCATED_NAMES_PAGE_SIZE)), TRUNCATED_NAMES_PAGE_SIZE);
    const page = await ctx.db.query('meets').paginate({ cursor: cursor ?? null, numItems: pageSize });
    const pairs = [];
    for (const meet of page.page) {
      const athletes = await readAll(
        ctx.db
          .query('athletes')
          .withIndex('by_meet', (q) => q.eq('meet', meet.name)),
        MEET_ROSTER_MAX,
        'athletes of one meet',
      );
      const byKey = new Map<string, typeof athletes>();
      for (const athlete of athletes) {
        const key = normalizeName(athlete.name);
        byKey.set(key, [...(byKey.get(key) ?? []), athlete]);
      }
      for (const full of athletes) {
        const words = normalizeName(full.name).split(' ');
        for (let n = 2; n < words.length; n++) {
          for (const short of byKey.get(words.slice(0, n).join(' ')) ?? []) {
            if (short.memberId !== full.memberId && !(hasNoMemberId(short.memberId) && hasNoMemberId(full.memberId))) continue;
            pairs.push({ meet: meet.name, truncated: { id: short._id, name: short.name, memberId: short.memberId }, full: { id: full._id, name: full.name, memberId: full.memberId } });
          }
        }
      }
    }
    return { pairs, cursor: page.continueCursor, isDone: page.isDone };
  },
});

const MEMBER_WSO_READS = 50;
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
      const rows = await ctx.db
        .query('athletes')
        .withIndex('by_memberId_and_wso', (q) => q.eq('memberId', memberId).gt('wso', ''))
        .take(MEMBER_WSO_READS);
      let best: { wso: string; date: string; created: number } | null = null;
      for (const row of rows) {
        const wso = (row.wso ?? '').trim();
        if (wso === '') continue;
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
