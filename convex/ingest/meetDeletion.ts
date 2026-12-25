import { v } from 'convex/values';
import { internalMutation, type MutationCtx } from '../_generated/server';
import type { Id, TableNames } from '../_generated/dataModel';
import { ENTRY_TARGETS_MAX, MEET_RESULT_TITLES_MAX, MEETS_OF_ONE_NAME_MAX, readAll } from '../lib/boundedRead';
import { mapInBatches } from '../lib/concurrency';
import { groupBy } from '../lib/groupBy';
import { typedKeys } from '../lib/json';
import { meetByName } from '../lib/meetData';
import { linkedResultTitles, rosterDocs, sessionDocs, sport80EntrantDocs } from '../lib/meetReads';
import { DOCUMENTS_BEFORE_THE_OVERFLOW_PROBE } from '../lib/readBudget';
import { ENTRIES_PAGE, entriesEventId, isFinishedNamesake, meetOfEntries } from '../lib/sport80Meets';
import { requireNonEmpty } from '../lib/validation';
import { viewChunksWithPrefix, viewHeadersWithPrefix } from '../lib/views';
import { meetViewsPrefix } from '../lib/viewKeys';
import { recordWrite } from './hints';

type StoredRow = { _id: Id<TableNames> };

const TARGET_LOOKUP_BATCH = 50;

const rowsOfOneMeet = <Row>(rows: { take(count: number): Promise<Row[]> }, what: string): Promise<Row[]> => readAll(rows, DOCUMENTS_BEFORE_THE_OVERFLOW_PROBE, `${what} of one meet`);

type TargetsByMeet = ReadonlyMap<string | null, StoredRow[]>;

const ROWS_OF_MEET = {
  entry_targets: async (_ctx, meet, targets) => targets.get(meet) ?? [],
  meets: (ctx, meet) => readAll(ctx.db.query('meets').withIndex('by_name', (q) => q.eq('name', meet)), MEETS_OF_ONE_NAME_MAX, 'meets of one name'),
  athletes: rosterDocs,
  session_schedule: sessionDocs,
  schedule_drafts: (ctx, meet) => rowsOfOneMeet(ctx.db.query('schedule_drafts').withIndex('by_meet', (q) => q.eq('meet', meet)), 'schedule drafts'),
  schedule_publications: (ctx, meet) => rowsOfOneMeet(ctx.db.query('schedule_publications').withIndex('by_meet_and_createdAt', (q) => q.eq('meet', meet)), 'schedule publications'),
  schedule_revisions: (ctx, meet) => rowsOfOneMeet(ctx.db.query('schedule_revisions').withIndex('by_meet', (q) => q.eq('meet', meet)), 'schedule revisions'),
  schedule_builder_loads: (ctx, meet) => rowsOfOneMeet(ctx.db.query('schedule_builder_loads').withIndex('by_meet', (q) => q.eq('meet', meet)), 'schedule builder loads'),
  sport80_entrants: sport80EntrantDocs,
  sport80_entrant_checks: (ctx, meet) => rowsOfOneMeet(ctx.db.query('sport80_entrant_checks').withIndex('by_meet', (q) => q.eq('meet', meet)), 'Sport80 checks'),
  meet_organizers: (ctx, meet) => rowsOfOneMeet(ctx.db.query('meet_organizers').withIndex('by_meet_and_userId', (q) => q.eq('meet', meet)), 'organizers'),
  saved_sessions: (ctx, meet) => rowsOfOneMeet(ctx.db.query('saved_sessions').withIndex('by_meet', (q) => q.eq('meet', meet)), 'saved sessions'),
  meet_result_titles: (ctx, meet) => readAll(linkedResultTitles(ctx, meet), MEET_RESULT_TITLES_MAX, 'results titles linked to one meet'),
  views: (ctx, meet) => viewHeadersWithPrefix(ctx, meetViewsPrefix(meet)),
  view_chunks: (ctx, meet) => viewChunksWithPrefix(ctx, meetViewsPrefix(meet)),
} satisfies Partial<Record<TableNames, (ctx: MutationCtx, meet: string, targets: TargetsByMeet) => Promise<StoredRow[]>>>;

type DeletedCounts = Record<keyof typeof ROWS_OF_MEET, number>;

const NONE_DELETED: Readonly<DeletedCounts> = {
  entry_targets: 0,
  meets: 0,
  athletes: 0,
  session_schedule: 0,
  schedule_drafts: 0,
  schedule_publications: 0,
  schedule_revisions: 0,
  schedule_builder_loads: 0,
  sport80_entrants: 0,
  sport80_entrant_checks: 0,
  meet_organizers: 0,
  saved_sessions: 0,
  meet_result_titles: 0,
  views: 0,
  view_chunks: 0,
};

async function meetOfTarget(ctx: MutationCtx, { label, url }: { label: string; url: string }): Promise<string | null> {
  if (!ENTRIES_PAGE.test(url)) return label;
  const stored = await meetOfEntries(ctx, { sourceId: entriesEventId(url), title: label });
  if (stored) return isFinishedNamesake({ status: stored.meet.status, bySource: stored.bySource }) ? null : stored.meet.name;
  const namesAnotherEvent = (await meetByName(ctx, label)) !== null;
  return namesAnotherEvent ? null : label;
}

async function entryTargetsByMeet(ctx: MutationCtx): Promise<TargetsByMeet> {
  const targets = await readAll(ctx.db.query('entry_targets'), ENTRY_TARGETS_MAX, 'entry targets');
  const owned = await mapInBatches(targets, TARGET_LOOKUP_BATCH, async (target) => ({ _id: target._id, meet: await meetOfTarget(ctx, target) }));
  return groupBy(owned, (target) => target.meet);
}

async function deleteMeet(ctx: MutationCtx, meet: string, targets: TargetsByMeet, dryRun: boolean): Promise<DeletedCounts> {
  const deleted = { ...NONE_DELETED };
  for (const table of typedKeys(ROWS_OF_MEET)) {
    const rows = await ROWS_OF_MEET[table](ctx, meet, targets);
    deleted[table] = rows.length;
    if (!dryRun) for (const row of rows) await ctx.db.delete(row._id);
  }
  if (typedKeys(deleted).every((table) => deleted[table] === 0)) throw new Error(`nothing is stored for a meet named ${JSON.stringify(meet)}`);
  return deleted;
}

async function markMeetDeleted(ctx: MutationCtx, meet: string, deleted: DeletedCounts): Promise<void> {
  const hint = { kind: 'meet', key: meet };
  await recordWrite(ctx, 'meets', [hint]);
  if (deleted.athletes > 0) await recordWrite(ctx, 'athletes', [hint, { kind: 'table', key: 'athletes' }]);
  if (deleted.session_schedule > 0) await recordWrite(ctx, 'session_schedule', [hint]);
  if (deleted.meet_result_titles > 0) await recordWrite(ctx, 'lifting_results', [hint]);
}

type MeetDeletion = { dryRun: boolean; deleted: DeletedCounts; meets: { meet: string; deleted: DeletedCounts }[] };

export const deleteMeets = internalMutation({
  args: { meets: v.union(v.string(), v.array(v.string())), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { meets, dryRun = true }): Promise<MeetDeletion> => {
    const names = new Set(typeof meets === 'string' ? [meets] : meets);
    if (names.size === 0) throw new Error('name at least one meet to delete');
    for (const name of names) requireNonEmpty('meet', name);
    const targets = await entryTargetsByMeet(ctx);
    const answer: MeetDeletion = { dryRun, deleted: { ...NONE_DELETED }, meets: [] };
    for (const meet of names) {
      const deleted = await deleteMeet(ctx, meet, targets, dryRun);
      if (!dryRun) await markMeetDeleted(ctx, meet, deleted);
      for (const table of typedKeys(deleted)) answer.deleted[table] += deleted[table];
      answer.meets.push({ meet, deleted });
    }
    return answer;
  },
});
