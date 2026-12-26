import { RESULTS_VIEW_FORMAT } from '../lib/performanceIds';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { clubAthleteCounts, computeStats, previousBests, statsInputs, statsViewItems, type PreviousBest } from '../lib/clubStats';
import { liftersOfEntries } from '../lib/lifterHistory';
import { NAMES_OF_LIFTER_MAX } from '../lib/boundedRead';
import { DOCUMENTS_ONE_QUERY_MAY_READ } from '../lib/readBudget';
import { rosterDocs, TIMELINE_READ_BATCH } from '../lib/meetReads';
import { isoDateOf } from '../lib/dates';
import { chunks } from '../lib/concurrency';
import { attempting, runHandler, type AttemptFailed } from '../lib/effects';
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { athletesWithSessions, computeMeetResults, computeRoster, computeScheduleRows, computeTimelines, INLINE_TIMELINES, meetByName, packageAthlete, packageStaticText, plainRoster, timelineKeys, timelineMeta, toApiMeet, type Timeline, type TimelinesView } from '../lib/meetData';
import { storedTimelinesWithChanges } from '../lib/changedTimelines';
import { normalizeName } from '../lib/names';
import { ADAPTIVE_RECORDS_SEASON_START, computeAdaptiveRecords, clubNamesPage, computeIntlRankings, keepBestTotal, type LinkedTotal, nationalRankingOf, nationalRankingPage, computeStandards, computeWsoList, computeWsoRows } from '../lib/referenceData';
import { writeQualifyingTotalsViews, writeRecordsViews } from '../lib/referenceViews';
import { compareBytes } from '../lib/sort';
import { etagOf } from '../lib/etag';
import type { Doc } from '../_generated/dataModel';
import { sourceVersions } from '../schema';
import { everyFederation } from '../lib/federations';
import { adaptiveKey, ADAPTIVE_VIEW_GENDERS, MEET_PART_SOURCES, meetKey, meetSessionKey, meetSessionPrefix, natHintKey, natKey, REF_VIEWS, VIEW_SOURCES, wsoKey } from '../lib/viewKeys';
import { deleteViewsWithPrefix, jsonChunks, snapshotVersions, textChunks, viewHeader, writeView, type SourceTable, type SourceVersion } from '../lib/views';
import { clubLabels, clubSpellingGroups } from '../lib/clubs';

const TIMELINE_YEARS = 3;

const natArgs = { federation: v.string(), ageCategory: v.string() };

const rankedTotals = v.array(v.object({ name: v.string(), total: v.number(), lifter_id: v.optional(v.string()), sole_lifter_id: v.optional(v.string()) }));

export const natPage = internalQuery({
  args: { ...natArgs, cursor: v.union(v.string(), v.null()) },
  returns: v.object({ rows: rankedTotals, cursor: v.string(), isDone: v.boolean(), sources: sourceVersions, revision: v.union(v.string(), v.null()) }),
  handler: async (ctx, { federation, ageCategory, cursor }) => {
    const sources = await snapshotVersions(ctx, VIEW_SOURCES.nat);
    const hint = await ctx.db.query('view_hints').withIndex('by_kind_key', (q) => q.eq('kind', 'nat').eq('key', natHintKey(federation, ageCategory))).first();
    const revision = hint ? `${hint._id}:${hint.seq ?? 0}` : null;
    return { ...(await nationalRankingPage(ctx, federation, ageCategory, cursor)), sources, revision };
  },
});

type NatPage = { rows: LinkedTotal[]; cursor: string; isDone: boolean; sources: SourceVersion[]; revision: string | null };

class RankingChanged extends Data.TaggedError('RankingChanged')<{ message: string }> {}

const readNatOnce = Effect.fnUntraced(function* (ctx: ActionCtx, args: { federation: string; ageCategory: string }) {
  const best = new Map<string, LinkedTotal>();
  let cursor: string | null = null;
  let sources: SourceVersion[] | null = null;
  let revision: string | null = null;
  for (;;) {
    const page: NatPage = yield* attempting((): Promise<NatPage> => ctx.runQuery(internal.views.natPage, { ...args, cursor }));
    if (cursor === null) revision = page.revision;
    else if (revision !== page.revision) return yield* new RankingChanged({ message: `Results changed while reading ${args.federation} ${args.ageCategory}; retry the ranking` });
    sources ??= page.sources;
    for (const row of page.rows) keepBestTotal(best, row);
    if (page.isDone) return { rows: nationalRankingOf(best.values()), sources };
    cursor = page.cursor;
  }
});

const readNat = (ctx: ActionCtx, args: { federation: string; ageCategory: string }) =>
  readNatOnce(ctx, args).pipe(Effect.retry({ while: (error) => error instanceof RankingChanged, times: 1 }));

export const computeNat = internalAction({
  args: natArgs,
  returns: v.object({ chunks: v.array(v.string()), sources: sourceVersions }),
  handler: (ctx, args): Promise<{ chunks: string[]; sources: SourceVersion[] }> =>
    runHandler(readNat(ctx, args).pipe(Effect.map(({ rows, sources }) => ({ chunks: jsonChunks(rows), sources })))),
});

export const storeNat = internalMutation({
  args: { ...natArgs, chunks: v.array(v.string()), count: v.number(), sources: sourceVersions },
  returns: v.number(),
  handler: async (ctx, { federation, ageCategory, chunks, count, sources }) => {
    const key = natKey(federation, ageCategory);
    const published = await viewHeader(ctx, key);
    if (published?.sources?.some((prior) => sources.some((next) => next.table === prior.table && next.version < prior.version))) return 0;
    await writeView(ctx, key, chunks, sources);
    return count;
  },
});

export const buildNat = internalAction({
  args: natArgs,
  returns: v.number(),
  handler: (ctx, args): Promise<number> =>
    runHandler(
      readNat(ctx, args).pipe(
        Effect.flatMap(({ rows, sources }) => attempting((): Promise<number> => ctx.runMutation(internal.views.storeNat, { ...args, chunks: jsonChunks(rows), count: rows.length, sources }))),
      ),
    ),
});

export const buildMeet = internalMutation({
  args: { meet: v.string() },
  handler: async (ctx, { meet }) => {
    const sources = await snapshotVersions(ctx, ['meets', 'athletes', 'session_schedule', 'lifting_results']);
    const pick = (part: keyof typeof MEET_PART_SOURCES) =>
      sources.filter((s) => (MEET_PART_SOURCES[part] as readonly string[]).includes(s.table));
    const schedule = await computeScheduleRows(ctx, meet);
    const roster = await computeRoster(ctx, meet, schedule);
    const results = await computeMeetResults(ctx, meet);
    const keys = Array.from(new Set(roster.map((a) => normalizeName(a.name)))).sort(compareBytes);
    await writeView(ctx, meetKey(meet, 'schedule'), jsonChunks(schedule), pick('schedule'));
    await writeView(ctx, meetKey(meet, 'sessions'), jsonChunks(athletesWithSessions(roster)), pick('sessions'));
    await writeView(ctx, meetKey(meet, 'athletes'), jsonChunks(plainRoster(roster, meet)), pick('athletes'));
    await writeView(ctx, meetKey(meet, 'keys'), jsonChunks(keys), pick('keys'));
    await writeView(ctx, meetKey(meet, 'results'), jsonChunks(results), pick('results'), { meta: RESULTS_VIEW_FORMAT });
    const meetRow = await meetByName(ctx, meet);
    if (meetRow) {
      const staticText = packageStaticText(toApiMeet(meetRow), schedule, roster.map(packageAthlete), results);
      await writeView(ctx, meetKey(meet, 'package_static'), textChunks(staticText), pick('package_static'), { text: true });
    } else {
      await deleteViewsWithPrefix(ctx, meetKey(meet, 'package_static'));
    }
    const bySession = new Map<number, ReturnType<typeof athletesWithSessions>>();
    for (const row of athletesWithSessions(roster)) {
      if (row.session_number === null || row.date === null) continue;
      const list = bySession.get(row.session_number) ?? [];
      list.push(row);
      bySession.set(row.session_number, list);
    }
    const written = new Set<string>();
    for (const [sessionNumber, rows] of bySession) {
      const key = meetSessionKey(meet, sessionNumber);
      await writeView(ctx, key, jsonChunks(rows), pick('sessions'));
      written.add(key);
    }
    await deleteViewsWithPrefix(ctx, meetSessionPrefix(meet), written);
    return { athletes: roster.length, results: results.length, sessions: bySession.size };
  },
});

function yearsAgo(years: number): string {
  const now = new Date();
  now.setUTCFullYear(now.getUTCFullYear() - years);
  return isoDateOf(now.getTime());
}

type RosterRow = Pick<Doc<'athletes'>, '_id' | 'name' | 'memberId'>;

const rosterTag = (roster: readonly RosterRow[]): string =>
  etagOf(JSON.stringify(roster.map(({ _id, name, memberId }) => JSON.stringify([_id, name, memberId])).sort(compareBytes)));

function checkRoster(meet: string, planned: string, roster: readonly RosterRow[]) {
  if (rosterTag(roster) !== planned) throw new Error(`The roster changed while building views for ${meet}`);
}

type TimelinePlan = { batches: string[][]; sources: SourceVersion[]; horizon: string; roster: string };

export const buildMeetTimelines = internalMutation({
  args: {
    meet: v.string(),
    changed: v.optional(v.array(v.string())),
    prepared: v.optional(v.object({ chunks: v.array(v.string()), count: v.number(), horizon: v.string(), sources: sourceVersions, roster: v.string() })),
  },
  handler: async (ctx, { meet, changed, prepared }): Promise<number | TimelinePlan> => {
    const key = meetKey(meet, 'timelines');
    if (prepared) {
      checkRoster(meet, prepared.roster, await rosterDocs(ctx, meet));
      await writeView(ctx, key, prepared.chunks, prepared.sources, { meta: timelineMeta(prepared.horizon) });
      return prepared.count;
    }
    const sources = await snapshotVersions(ctx, VIEW_SOURCES.meetTimelines);
    const horizon = yearsAgo(TIMELINE_YEARS);
    let view = changed === undefined ? null : await storedTimelinesWithChanges(ctx, meet, changed, horizon);
    if (!view) {
      const roster = await rosterDocs(ctx, meet);
      const names = [...new Set(roster.map((a) => a.name))].sort(compareBytes);
      if (names.length > INLINE_TIMELINES) return { batches: chunks(names, TIMELINE_READ_BATCH), sources, horizon, roster: rosterTag(roster) };
      view = [['names', names], ...(await computeTimelines(ctx, names, horizon))];
    }
    await writeView(ctx, key, jsonChunks(view), sources, { meta: timelineMeta(horizon) });
    return view.length - 1;
  },
});

export const timelineBatch = internalQuery({
  args: { names: v.array(v.string()), horizon: v.string() },
  handler: (ctx, { names, horizon }) => computeTimelines(ctx, names, horizon),
});

export const buildTimelines = Effect.fnUntraced(function* (
  ctx: ActionCtx, meet: string, changed?: string[],
): Effect.fn.Return<void, AttemptFailed> {
  const args = changed ? { meet, changed } : { meet };
  const plan = yield* attempting((): Promise<number | TimelinePlan> => ctx.runMutation(internal.views.buildMeetTimelines, args));
  if (typeof plan === 'number') return;
  const { sources, horizon, roster } = plan;
  const names = plan.batches.flat();
  const view: TimelinesView = [['names', names]];
  for (const batch of chunks(timelineKeys(names), TIMELINE_READ_BATCH)) {
    const page = yield* attempting((): Promise<Timeline[]> => ctx.runQuery(internal.views.timelineBatch, { names: batch, horizon }));
    view.push(...page);
  }
  const prepared = { chunks: jsonChunks(view), count: view.length - 1, horizon, sources, roster };
  yield* attempting(() => ctx.runMutation(internal.views.buildMeetTimelines, { meet, prepared }));
});

const priorKey = { key: v.string(), before: v.string(), lifter: v.optional(v.union(v.string(), v.null())) };
const statsMember = v.object({ id: v.id('athletes'), name: v.string(), memberId: v.string() });
const verifiedMember = v.object({ id: v.id('athletes'), lifter: v.string() });

const STATS_PREVIOUS_BEST_BATCH = 200;
const STATS_MEMBER_BATCH = Math.floor(DOCUMENTS_ONE_QUERY_MAY_READ / (NAMES_OF_LIFTER_MAX + 1));

export const buildMeetStats = internalMutation({
  args: {
    meet: v.string(),
    sources: sourceVersions,
    planned: v.string(),
    known: v.array(v.array(v.object({ ...priorKey, best: v.union(v.number(), v.null()) }))),
    members: v.array(v.array(verifiedMember)),
  },
  handler: async (ctx, { meet, sources, planned, known, members }) => {
    const roster = await rosterDocs(ctx, meet);
    checkRoster(meet, planned, roster);
    const verified = new Map(members.flat().map(({ id, lifter }) => [id, lifter]));
    const { rows, latest } = await computeStats(ctx, meet, undefined, known.flat(), verified);
    await writeView(ctx, meetKey(meet, 'stats'), jsonChunks(statsViewItems(rows, clubAthleteCounts(roster))), sources, { meta: latest });
    return rows.length;
  },
});

export const statsBuildPlan = internalQuery({
  args: { meet: v.string() },
  handler: async (ctx, { meet }) => {
    const sources = await snapshotVersions(ctx, VIEW_SOURCES.meetStats);
    const { wanted, members, roster } = await statsInputs(ctx, meet);
    return { sources, planned: rosterTag(roster), wanted: chunks(wanted, STATS_PREVIOUS_BEST_BATCH), members: chunks(members, STATS_MEMBER_BATCH) };
  },
});

export const statsMembers = internalQuery({
  args: { entries: v.array(statsMember) },
  returns: v.array(verifiedMember),
  handler: async (ctx, { entries }) =>
    [...await liftersOfEntries(ctx, entries)].map(([entry, lifter]) => ({ id: entry.id, lifter })),
});

export const statsPreviousBests = internalQuery({
  args: { wanted: v.array(v.object(priorKey)) },
  handler: async (ctx, { wanted }) => await previousBests(ctx, wanted),
});

type StatsInputs = Awaited<ReturnType<typeof statsInputs>>;
type StatsPlan = { sources: SourceVersion[]; planned: string; wanted: StatsInputs['wanted'][]; members: StatsInputs['members'][] };
type CheckedMember = { id: StatsInputs['members'][number]['id']; lifter: string };

export const buildStats = Effect.fnUntraced(function* (ctx: ActionCtx, meet: string): Effect.fn.Return<void, AttemptFailed> {
  const plan = yield* attempting((): Promise<StatsPlan> => ctx.runQuery(internal.views.statsBuildPlan, { meet }));
  const members: CheckedMember[][] = [];
  for (const entries of plan.members) {
    members.push(yield* attempting((): Promise<CheckedMember[]> => ctx.runQuery(internal.views.statsMembers, { entries })));
  }
  const known: PreviousBest[][] = [];
  for (const wanted of plan.wanted) {
    known.push(yield* attempting((): Promise<PreviousBest[]> => ctx.runQuery(internal.views.statsPreviousBests, { wanted })));
  }
  yield* attempting(() => ctx.runMutation(internal.views.buildMeetStats, { meet, sources: plan.sources, planned: plan.planned, known, members }));
});

async function writeComputed(
  ctx: MutationCtx,
  key: string,
  tables: readonly SourceTable[],
  compute: () => Promise<unknown[]>,
): Promise<void> {
  const sources = await snapshotVersions(ctx, tables);
  await writeView(ctx, key, jsonChunks(await compute()), sources);
}

export const buildReferenceTables = internalMutation({
  args: {},
  handler: async (ctx) => {
    await writeRecordsViews(ctx);
    await writeComputed(ctx, REF_VIEWS.standards, VIEW_SOURCES.standards, () => computeStandards(ctx));
    await writeQualifyingTotalsViews(ctx);
    await writeComputed(ctx, REF_VIEWS.intl_rankings, VIEW_SOURCES.intl_rankings, () => computeIntlRankings(ctx));
    for (const gender of ADAPTIVE_VIEW_GENDERS) {
      await writeComputed(ctx, adaptiveKey(gender, ADAPTIVE_RECORDS_SEASON_START), VIEW_SOURCES.adaptive, () =>
        computeAdaptiveRecords(ctx, gender, ADAPTIVE_RECORDS_SEASON_START),
      );
    }
  },
});

export const clubsPage = internalQuery({
  args: { after: v.union(v.string(), v.null()) },
  returns: v.object({
    clubs: v.array(v.string()),
    after: v.union(v.string(), v.null()),
    sources: sourceVersions,
  }),
  handler: async (ctx, { after }) => {
    const sources = await snapshotVersions(ctx, VIEW_SOURCES.clubs);
    return { ...(await clubNamesPage(ctx, after)), sources };
  },
});

export const storeClubs = internalMutation({
  args: { clubs: v.array(v.string()), sources: sourceVersions },
  returns: v.null(),
  handler: async (ctx, { clubs, sources }) => {
    await writeView(ctx, REF_VIEWS.clubs, jsonChunks(clubLabels(clubs)), sources);
    await writeView(ctx, REF_VIEWS.club_spellings, jsonChunks(clubSpellingGroups(clubs)), sources);
    return null;
  },
});

type ClubsPage = { clubs: string[]; after: string | null; sources: SourceVersion[] };

const readClubs = Effect.fnUntraced(function* (ctx: ActionCtx) {
  const clubs: string[] = [];
  let sources: SourceVersion[] | null = null;
  let after: string | null = null;
  do {
    const page: ClubsPage = yield* attempting((): Promise<ClubsPage> => ctx.runQuery(internal.views.clubsPage, { after }));
    sources ??= page.sources;
    clubs.push(...page.clubs);
    after = page.after;
  } while (after !== null);
  return { clubs, sources };
});

export const buildClubs = internalAction({
  args: {},
  returns: v.null(),
  handler: (ctx): Promise<null> =>
    runHandler(readClubs(ctx).pipe(Effect.flatMap(({ clubs, sources }) => attempting((): Promise<null> => ctx.runMutation(internal.views.storeClubs, { clubs, sources }))), Effect.as(null))),
});

export const computeClubs = internalAction({
  args: {},
  returns: v.string(),
  handler: (ctx): Promise<string> => runHandler(readClubs(ctx).pipe(Effect.map(({ clubs }) => JSON.stringify(clubLabels(clubs))))),
});

export const buildWso = internalMutation({
  args: {},
  handler: async (ctx) => {
    const sources = await snapshotVersions(ctx, VIEW_SOURCES.wso);
    const wsos = await computeWsoList(ctx, everyFederation);
    await writeView(ctx, REF_VIEWS.wso_list, jsonChunks(wsos), sources);
    for (const wso of wsos) {
      await writeView(ctx, wsoKey(wso), jsonChunks(await computeWsoRows(ctx, wso, everyFederation)), sources);
    }
    await deleteViewsWithPrefix(ctx, 'wso|', new Set(wsos.map(wsoKey)));
    return wsos.length;
  },
});
