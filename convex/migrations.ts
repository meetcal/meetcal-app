import { itemAt, last } from './lib/json';
import { EVENT_RESULTS_MAX, MEETS_MAX, MEET_ROSTER_MAX, REFERENCE_TABLE_ROWS_MAX, WSO_RECORDS_MAX, readAll } from './lib/boundedRead';
import { USER_SAVED_SESSIONS_MAX } from './users';
import { v } from 'convex/values';
import { logInLines } from './lib/logLines';
import { internalAction, internalMutation, internalQuery, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { isPlaceholderMemberId, ONE_OFF_MEMBER_ID } from './lib/memberIds';
import { normalizeName } from './lib/names';
import { normalizeAgeCategory, normalizeGender } from './lib/normalize';
import { canonicalMeetDate, isValidIsoDate } from './lib/validation';
import { daysBetween } from './lib/dates';
import { SAME_MEET_TOLERANCE_DAYS } from './lib/lifters';
import { isDatedResult, UNDATED_RESULT_DATE } from './lib/results';
import { compareBytes } from './lib/sort';
import { isMaintainedWso } from './lib/wsoSources';
import { writeHistories } from './lib/history';
import { hasSession, isJunkEntrant, isJunkMeetName } from './lib/roster';
import { bareWeightClass } from './lib/weightClass';
import {
  athleteKeys,
  deleteResultRows,
  eventResultsByKey,
  recordWrite,
  resultHints,
  sameEditionDates,
  sameResultValues,
  type WriteHint,
} from './ingest';

const BACKFILL_PAGE_SIZE = 500;
const DEDUPE_BATCH = 200;

export const backfillNameKeys = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), patched: v.optional(v.number()) },
  handler: async (ctx, { cursor, patched = 0 }) => {
    const page = await ctx.db
      .query('lifting_results')
      .paginate({ cursor: cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    let count = patched;
    for (const row of page.page) {
      const nameKey = normalizeName(row.name);
      if (row.nameKey !== nameKey) {
        await ctx.db.patch(row._id, { nameKey });
        count += 1;
      }
    }
    if (page.isDone) {
      console.log(`backfillNameKeys: done, ${count} rows patched`);
      await ctx.scheduler.runAfter(0, internal.views.rebuildAll, {});
      return;
    }
    await ctx.scheduler.runAfter(0, internal.migrations.backfillNameKeys, {
      cursor: page.continueCursor,
      patched: count,
    });
  },
});

export const normalizeReferenceCasing = internalMutation({
  args: {
    table: v.union(
      v.literal('standards'),
      v.literal('records'),
      v.literal('wso_records'),
      v.literal('qualifying_totals'),
      v.literal('intl_rankings'),
    ),
  },
  handler: async (ctx, { table }) => {
    const rows = (await readAll(ctx.db.query(table), REFERENCE_TABLE_ROWS_MAX, 'rows of one reference table')).sort((a, b) => b._creationTime - a._creationTime);
    const naturalKey = (row: Record<string, unknown>): string | null => {
      switch (table) {
        case 'standards':
          return JSON.stringify([row.ageCategory, row.gender, row.weightClass]);
        case 'records':
          return JSON.stringify([row.recordType, row.ageCategory, row.gender, row.weightClass]);
        case 'wso_records':
          return JSON.stringify([row.wso, row.ageCategory, row.gender, row.weightClass]);
        case 'qualifying_totals':
          return JSON.stringify([row.eventName, row.gender, row.ageCategory, row.weightClass]);
        case 'intl_rankings':
          return null;
      }
    };
    const seen = new Set<string>();
    let patched = 0;
    let deleted = 0;
    for (const row of rows) {
      const normalized: { gender?: string; ageCategory?: string } = {};
      if (typeof row.gender === 'string') normalized.gender = normalizeGender(row.gender);
      if (typeof row.ageCategory === 'string') normalized.ageCategory = normalizeAgeCategory(row.ageCategory);
      const key = naturalKey({ ...row, ...normalized });
      if (key !== null && seen.has(key)) {
        await ctx.db.delete(row._id);
        deleted += 1;
        continue;
      }
      if (key !== null) seen.add(key);
      if (normalized.gender !== row.gender || normalized.ageCategory !== row.ageCategory) {
        await ctx.db.patch(row._id, normalized);
        patched += 1;
      }
    }
    if (patched + deleted > 0) await recordWrite(ctx, table, [{ kind: 'table', key: table }]);
    return { rows: rows.length, patched, deleted };
  },
});

const COUNTED_TABLES = v.union(
  v.literal('athletes'),
  v.literal('lifting_results'),
  v.literal('meets'),
  v.literal('wso_records'),
  v.literal('records'),
  v.literal('standards'),
  v.literal('qualifying_totals'),
  v.literal('intl_rankings'),
  v.literal('session_schedule'),
  v.literal('saved_sessions'),
  v.literal('user_preferences'),
);

export const countPage = internalQuery({
  args: { table: COUNTED_TABLES, cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { table, cursor }) => {
    const page = await ctx.db.query(table).paginate({ cursor: cursor ?? null, numItems: 8000 });
    return { count: page.page.length, cursor: page.continueCursor, isDone: page.isDone };
  },
});

export const normalizeAthleteGenders = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), patched: v.optional(v.number()) },
  handler: async (ctx, { cursor, patched = 0 }) => {
    const page = await ctx.db.query('athletes').paginate({ cursor: cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    const meets = new Set<string>();
    let count = patched;
    for (const row of page.page) {
      const gender = normalizeGender(row.gender);
      if (gender === row.gender) continue;
      await ctx.db.patch(row._id, { gender });
      meets.add(row.meet);
      count += 1;
    }
    if (meets.size > 0) {
      await recordWrite(ctx, 'athletes', [...[...meets].map((meet) => ({ kind: 'meet', key: meet })), { kind: 'table', key: 'athletes' }]);
    }
    if (page.isDone) {
      console.log(`normalizeAthleteGenders: done, ${count} athletes patched`);
      return;
    }
    await ctx.scheduler.runAfter(0, internal.migrations.normalizeAthleteGenders, { cursor: page.continueCursor, patched: count });
  },
});

function isCopy(a: Doc<'lifting_results'>, b: Doc<'lifting_results'>): boolean {
  return sameEditionDates(a.date, b.date) && sameResultValues(a, b) && a.federation === b.federation && a.adaptive === b.adaptive;
}

function copySets(rows: readonly Doc<'lifting_results'>[]): Doc<'lifting_results'>[][] {
  const sets: Doc<'lifting_results'>[][] = [];
  for (const row of rows) {
    const set = sets.find((candidate) => isCopy(itemAt(candidate, 0), row));
    if (set) set.push(row);
    else sets.push([row]);
  }
  return sets;
}

export const dedupeLiftingResults = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    lastEventId: v.optional(v.string()),
    deleted: v.optional(v.number()),
    left: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, { cursor, lastEventId, deleted = 0, left = 0, dryRun = false }) => {
    const page = await ctx.db
      .query('lifting_results')
      .withIndex('by_event_and_name')
      .paginate({ cursor: cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    const events = [...new Set(page.page.map((row) => row.eventId))].filter((eventId) => eventId !== lastEventId);
    const sets: Doc<'lifting_results'>[][] = [];
    const unresolved: string[] = [];
    for (const eventId of events) {
      for (const rows of (await eventResultsByKey(ctx, eventId)).values()) {
        const identity = copySets(rows);
        sets.push(...identity.filter((set) => set.length > 1));
        if (identity.length > 1) {
          const { meet, name, age } = itemAt(rows, 0);
          const values = identity.map((set) => `${itemAt(set, 0).date} total ${itemAt(set, 0).total ?? '-'} bw ${itemAt(set, 0).bodyWeight ?? '-'}${set.length > 1 ? ` (x${set.length})` : ''}`);
          unresolved.push(`event ${eventId} ${JSON.stringify(meet)} ${JSON.stringify(name)} ${age ?? '(no age)'}: ${values.join('; ')}`);
        }
      }
    }
    const total = sets.reduce((sum, set) => sum + set.length - 1, 0);
    let removed = 0;
    if (dryRun) {
      removed = total;
    } else {
      const doomed: Doc<'lifting_results'>[] = [];
      for (const set of sets) {
        const kept = last(set);
        const older = set.slice(0, -1).slice(0, DEDUPE_BATCH - doomed.length);
        if (older.length === 0) break;
        const legacyId = kept.legacyId ?? older.find((row) => row.legacyId !== undefined)?.legacyId;
        if (legacyId !== kept.legacyId) await ctx.db.patch(kept._id, { legacyId });
        doomed.push(...older);
      }
      removed = await deleteResultRows(ctx, doomed);
      if (total > DEDUPE_BATCH) {
        await ctx.scheduler.runAfter(0, internal.migrations.dedupeLiftingResults, {
          cursor: cursor ?? null,
          deleted: deleted + removed,
          left,
          ...(lastEventId === undefined ? {} : { lastEventId }),
        });
        return;
      }
    }
    logInLines('dedupeLiftingResults: left', unresolved);
    const counts = { deleted: deleted + removed, left: left + unresolved.length };
    if (page.isDone) {
      console.log(
        `dedupeLiftingResults: done${dryRun ? ' (dry run)' : ''}, ${counts.deleted} duplicate rows ${dryRun ? 'to delete' : 'deleted'}, ` +
          `${counts.left} identities left for a person (logged above)`,
      );
      return;
    }
    await ctx.scheduler.runAfter(0, internal.migrations.dedupeLiftingResults, {
      cursor: page.continueCursor,
      lastEventId: page.page[page.page.length - 1]?.eventId ?? lastEventId,
      ...counts,
      ...(dryRun ? { dryRun } : {}),
    });
  },
});

export const duplicateMeetNames = internalQuery({
  args: {},
  handler: async (ctx) => {
    const byName = new Map<string, Doc<'meets'>[]>();
    for (const meet of await readAll(ctx.db.query('meets'), MEETS_MAX, 'meets')) byName.set(meet.name, [...(byName.get(meet.name) ?? []), meet]);
    return [...byName]
      .filter(([, meets]) => meets.length > 1)
      .map(([name, meets]) => ({
        name,
        meets: meets
          .sort((a, b) => a._creationTime - b._creationTime)
          .map((meet) => ({ id: meet._id, federation: meet.federation ?? null, startDate: meet.startDate, endDate: meet.endDate, status: meet.status })),
      }));
  },
});

export const padMeetDates = internalMutation({
  args: {},
  handler: async (ctx) => {
    const hints: { kind: 'meet'; key: string }[] = [];
    const unreadable: string[] = [];
    for (const meet of await readAll(ctx.db.query('meets'), MEETS_MAX, 'meets')) {
      const startDate = canonicalMeetDate(meet.startDate);
      const endDate = canonicalMeetDate(meet.endDate);
      if (startDate === null || endDate === null) {
        unreadable.push(meet.name);
        continue;
      }
      if (startDate === meet.startDate && endDate === meet.endDate) continue;
      await ctx.db.patch(meet._id, { startDate, endDate, updatedAt: Date.now() });
      hints.push({ kind: 'meet', key: meet.name });
    }
    if (hints.length > 0) await recordWrite(ctx, 'meets', hints);
    return { padded: hints.map((hint) => hint.key), unreadable };
  },
});

export function rosterLeftover(row: Doc<'athletes'>, meetRows: readonly Doc<'athletes'>[], junkMeet: boolean): string | null {
  if (junkMeet) return 'junk meet';
  if (isJunkEntrant(row)) return 'placeholder';
  if (hasSession(row)) return null;
  const key = normalizeName(row.name);
  const same = meetRows.filter(
    (other) => other._id !== row._id && normalizeName(other.name) === key && normalizeGender(other.gender) === normalizeGender(row.gender),
  );
  if (same.some((other) => hasSession(other) && bareWeightClass(other.weightClass) === bareWeightClass(row.weightClass))) return 'start list copy';
  if (
    ONE_OFF_MEMBER_ID.test(row.memberId) &&
    same.some((other) => Math.abs(other.age - row.age) <= 1 && !ONE_OFF_MEMBER_ID.test(other.memberId) && !isPlaceholderMemberId(other.memberId))
  ) {
    return 'stale one-off id';
  }
  return null;
}

export const cleanupRosterRows = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    lastMeet: v.optional(v.string()),
    deleted: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, { cursor, lastMeet, deleted = 0, dryRun = true }) => {
    const page = await ctx.db
      .query('athletes')
      .withIndex('by_meet')
      .paginate({ cursor: cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    const meets = [...new Set(page.page.map((row) => row.meet))].filter((meet) => meet !== lastMeet);
    const found: string[] = [];
    let count = deleted;
    for (const meet of meets) {
      const rows = await readAll(
        ctx.db
          .query('athletes')
          .withIndex('by_meet', (q) => q.eq('meet', meet)),
        MEET_ROSTER_MAX,
        'athletes of one meet',
      );
      const junkMeet =
        isJunkMeetName(meet) &&
        (await ctx.db
          .query('meets')
          .withIndex('by_name', (q) => q.eq('name', meet))
          .first()) === null;
      const candidates = rows.flatMap((row) => {
        const reason = rosterLeftover(row, rows, junkMeet);
        return reason === null ? [] : [{ row, reason }];
      });
      const doomed = [];
      for (const candidate of candidates) {
        if (candidate.reason === 'stale one-off id') {
          const elsewhere = await ctx.db
            .query('athletes')
            .withIndex('by_memberId', (q) => q.eq('memberId', candidate.row.memberId))
            // oxlint-disable-next-line convex/no-filter-in-query -- reads one member id's few registrations for one held at another meet
            .filter((q) => q.neq(q.field('meet'), meet))
            .first();
          if (elsewhere) continue;
        }
        doomed.push(candidate);
      }
      if (doomed.length === 0) continue;
      const reasons: Record<string, number> = {};
      for (const { reason } of doomed) reasons[reason] = (reasons[reason] ?? 0) + 1;
      const examples = doomed.slice(0, 3).map(({ row, reason }) => `${row.name} (${row.memberId}, ${reason})`);
      found.push(`${JSON.stringify(meet)}: ${doomed.length} of ${rows.length} ${JSON.stringify(reasons)}, e.g. ${examples.join('; ')}`);
      count += doomed.length;
      if (dryRun) continue;
      for (const { row } of doomed) await ctx.db.delete(row._id);
      await recordWrite(ctx, 'athletes', [
        { kind: 'meet', key: meet },
        { kind: 'table', key: 'athletes' },
      ]);
    }
    logInLines(`cleanupRosterRows${dryRun ? ' (dry run)' : ''}:`, found);
    if (page.isDone) {
      console.log(`cleanupRosterRows: done${dryRun ? ' (dry run)' : ''}, ${count} roster rows ${dryRun ? 'to delete' : 'deleted'}`);
      return;
    }
    await ctx.scheduler.runAfter(0, internal.migrations.cleanupRosterRows, {
      cursor: page.continueCursor,
      lastMeet: page.page[page.page.length - 1]?.meet ?? lastMeet,
      deleted: count,
      ...(dryRun ? {} : { dryRun }),
    });
  },
});

export const dedupeSavedSessions = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    lastGroup: v.optional(v.string()),
    deleted: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, { cursor, lastGroup, deleted = 0, dryRun = false }) => {
    const page = await ctx.db
      .query('saved_sessions')
      .withIndex('by_sessionId_and_userId')
      .paginate({ cursor: cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    const groups = new Map<string, { sessionId: string; userId: string }>();
    const groupKey = (row: { sessionId: string; userId: string }) => `${row.sessionId}\u0000${row.userId}`;
    for (const row of page.page) {
      const key = groupKey(row);
      if (key !== lastGroup) groups.set(key, { sessionId: row.sessionId, userId: row.userId });
    }
    let removed = 0;
    for (const { sessionId, userId } of groups.values()) {
      const rows = await readAll(
        ctx.db
          .query('saved_sessions')
          .withIndex('by_sessionId_and_userId', (q) => q.eq('sessionId', sessionId).eq('userId', userId)),
        USER_SAVED_SESSIONS_MAX,
        'saved sessions of one user',
      );
      if (rows.length < 2) continue;
      const kept = rows.reduce((newest, row) => (row.updatedAt > newest.updatedAt ? row : newest));
      for (const row of rows) {
        if (row._id === kept._id) continue;
        removed += 1;
        if (!dryRun) await ctx.db.delete(row._id);
      }
    }
    const total = deleted + removed;
    if (page.isDone) {
      console.log(`dedupeSavedSessions: done${dryRun ? ' (dry run)' : ''}, ${total} duplicate rows ${dryRun ? 'to delete' : 'deleted'}`);
      return;
    }
    const lastRow = page.page[page.page.length - 1];
    await ctx.scheduler.runAfter(0, internal.migrations.dedupeSavedSessions, {
      cursor: page.continueCursor,
      ...(lastRow ? { lastGroup: groupKey(lastRow) } : lastGroup === undefined ? {} : { lastGroup }),
      deleted: total,
      ...(dryRun ? { dryRun } : {}),
    });
  },
});

const REDATE_BATCH = 200;
const CROWDED_DATE_ROWS = 3;

export const redateEventResults = internalMutation({
  args: {
    eventId: v.string(),
    meet: v.string(),
    date: v.optional(v.string()),
    dryRun: v.optional(v.boolean()),
    keepDates: v.optional(v.array(v.string())),
    moveDates: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { eventId, meet, date, dryRun = true, keepDates = [], moveDates = [] }) => {
    const target =
      date ??
      (
        await ctx.db
          .query('meets')
          .withIndex('by_name', (q) => q.eq('name', meet))
          .first()
      )?.startDate;
    if (target === undefined) throw new Error(`no meet named ${JSON.stringify(meet)}: pass the event's "date"`);
    if (!isValidIsoDate(target)) throw new Error(`not a YYYY-MM-DD date: ${JSON.stringify(target)}`);
    const rows = (
      await readAll(
        ctx.db
          .query('lifting_results')
          .withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)),
        EVENT_RESULTS_MAX,
        'results of one event',
      )
    ).filter((row) => row.meet === meet);
    if (rows.length === 0) throw new Error(`event ${eventId} holds no results of ${JSON.stringify(meet)}`);
    const keep = new Set(keepDates);
    const move = new Set(moveDates);
    const wrong = rows.filter((row) => row.date !== target && !keep.has(row.date));
    const dates: Record<string, number> = {};
    for (const row of wrong) dates[row.date] = (dates[row.date] ?? 0) + 1;
    const crowded = Object.entries(dates)
      .filter(([day, count]) => count > CROWDED_DATE_ROWS && !move.has(day))
      .map(([day]) => day)
      .sort();
    const summary = { date: target, rows: rows.length, wrong: wrong.length, dates, crowded };
    if (dryRun) return { ...summary, redated: 0, remaining: wrong.length };
    if (crowded.length > 0) {
      throw new Error(
        `event ${eventId} ${JSON.stringify(meet)} holds over ${CROWDED_DATE_ROWS} results on ${crowded.join(', ')}: another edition or day of the meet? ` +
          `List each in "keepDates" to leave it, or "moveDates" to move it`,
      );
    }
    const batch = wrong.slice(0, REDATE_BATCH);
    const hints: WriteHint[] = [];
    for (const row of batch) {
      hints.push(...resultHints(row), ...resultHints({ ...row, date: target }));
      await ctx.db.patch(row._id, { date: target });
    }
    if (batch.length > 0) {
      await writeHistories(ctx, athleteKeys(hints));
      await recordWrite(ctx, 'lifting_results', hints);
    }
    return { ...summary, redated: batch.length, remaining: wrong.length - batch.length };
  },
});

type EventDates = { eventId: string; meet: string; dates: Record<string, number> };

const RESULT_DATE_PAGE = 4000;

export const resultDatePage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<{ groups: EventDates[]; cursor: string; isDone: boolean }> => {
    const page = await ctx.db
      .query('lifting_results')
      .withIndex('by_event_and_name')
      .paginate({ cursor, numItems: RESULT_DATE_PAGE });
    const groups = new Map<string, EventDates>();
    for (const row of page.page) {
      const id = JSON.stringify([row.eventId, row.meet]);
      const group = groups.get(id) ?? { eventId: row.eventId, meet: row.meet, dates: {} };
      group.dates[row.date] = (group.dates[row.date] ?? 0) + 1;
      groups.set(id, group);
    }
    return { groups: [...groups.values()], cursor: page.continueCursor, isDone: page.isDone };
  },
});

const MANY_DATES = 5;

export function suspectResultDates(dates: Record<string, number>): boolean {
  const counts = Object.values(dates);
  const rows = counts.reduce((sum, n) => sum + n, 0);
  return counts.length >= MANY_DATES && counts.length * 3 >= rows;
}

async function eventDateGroups(ctx: ActionCtx): Promise<EventDates[]> {
  const merged = new Map<string, EventDates>();
  let cursor: string | null = null;
  for (;;) {
    const page: { groups: EventDates[]; cursor: string; isDone: boolean } = await ctx.runQuery(internal.migrations.resultDatePage, { cursor });
    for (const group of page.groups) {
      const id = JSON.stringify([group.eventId, group.meet]);
      const into = merged.get(id);
      if (!into) merged.set(id, group);
      else for (const [date, n] of Object.entries(group.dates)) into.dates[date] = (into.dates[date] ?? 0) + n;
    }
    if (page.isDone) return [...merged.values()].sort((a, b) => compareBytes(a.eventId, b.eventId) || compareBytes(a.meet, b.meet));
    cursor = page.cursor;
  }
}

const rowCount = (dates: Record<string, number>) => Object.values(dates).reduce((sum, n) => sum + n, 0);

export const resultDateProblems = internalAction({
  args: {},
  handler: async (ctx): Promise<{ eventId: string; meet: string; rows: number; dates: number; first: string; last: string }[]> =>
    (await eventDateGroups(ctx))
      .filter((group) => suspectResultDates(group.dates))
      .map(({ eventId, meet, dates }) => {
        const sorted = Object.keys(dates).sort();
        return { eventId, meet, rows: rowCount(dates), dates: sorted.length, first: sorted[0] ?? '', last: sorted[sorted.length - 1] ?? '' };
      }),
});

export function mainResultDate(dates: Record<string, number>): string | null {
  let main: string | null = null;
  for (const [date, n] of Object.entries(dates)) {
    if (!isDatedResult(date)) continue;
    const best = main === null ? 0 : (dates[main] ?? 0);
    if (n > best || (n === best && main !== null && date > main)) main = date;
  }
  return main;
}

export function outlierResultDates(dates: Record<string, number>): string[] {
  const main = mainResultDate(dates);
  return Object.keys(dates)
    .filter((date) => date !== UNDATED_RESULT_DATE && (!isValidIsoDate(date) || (main !== null && daysBetween(date, main) > SAME_MEET_TOLERANCE_DAYS)))
    .sort();
}

type OutlierRow = { id: Id<'lifting_results'>; name: string; date: string; division: string | null; total: number | null };

export const outlierResultRows = internalQuery({
  args: { eventId: v.string(), meet: v.string(), dates: v.array(v.string()) },
  handler: async (ctx, { eventId, meet, dates }): Promise<OutlierRow[]> => {
    const wanted = new Set(dates);
    const rows = await readAll(
      ctx.db.query('lifting_results').withIndex('by_event_and_name', (q) => q.eq('eventId', eventId)),
      EVENT_RESULTS_MAX,
      'results of one event',
    );
    return rows
      .filter((row) => row.meet === meet && wanted.has(row.date))
      .map((row) => ({ id: row._id, name: row.name, date: row.date, division: row.age ?? null, total: row.total ?? null }))
      .sort((a, b) => compareBytes(a.date, b.date) || compareBytes(a.name, b.name));
  },
});

export const resultDateOutliers = internalAction({
  args: {},
  handler: async (ctx): Promise<{ eventId: string; meet: string; rows: number; mainDate: string | null; outliers: OutlierRow[] }[]> => {
    const found = [];
    for (const { eventId, meet, dates } of await eventDateGroups(ctx)) {
      const outlierDates = outlierResultDates(dates);
      if (outlierDates.length === 0) continue;
      const outliers: OutlierRow[] = await ctx.runQuery(internal.migrations.outlierResultRows, { eventId, meet, dates: outlierDates });
      found.push({ eventId, meet, rows: rowCount(dates), mainDate: mainResultDate(dates), outliers });
    }
    return found;
  },
});

export const deleteUnmaintainedWsoRecords = internalMutation({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }) => {
    const deleted: Record<string, number> = {};
    for (const row of await readAll(ctx.db.query('wso_records'), WSO_RECORDS_MAX, 'WSO records')) {
      if (isMaintainedWso(row.wso)) continue;
      deleted[row.wso] = (deleted[row.wso] ?? 0) + 1;
      if (!dryRun) await ctx.db.delete(row._id);
    }
    if (!dryRun && Object.keys(deleted).length > 0) await recordWrite(ctx, 'wso_records', [{ kind: 'table', key: 'wso_records' }]);
    console.log(`deleteUnmaintainedWsoRecords${dryRun ? ' (dry run)' : ''}: ${JSON.stringify(deleted)}`);
    return deleted;
  },
});
