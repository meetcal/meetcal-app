import { rosterDocs, sessionDocs, sport80EntrantDocs } from './lib/meetReads';
import { v } from 'convex/values';
import { internalMutation, mutation, query, type QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { refuseDeletedUser, requireUserId } from './lib/access';
import { meetByName } from './lib/meetData';
import { hasSession, rosterFieldsOf } from './lib/roster';
import { canonicalJson } from './lib/json';
import { sha256Hex } from './lib/tokens';
import { apiError, requireNonEmpty } from './lib/validation';
import { buildFromPublished, buildSchedule } from './lib/scheduleBuilder';
import type { BuiltSchedule, PublishedBase, PublishedBuild, RosterAthlete } from './lib/scheduleBuilderTypes';
import { NO_ROSTER_CHANGES, publishedOptions, publishedPlatforms, rosterChangesOf, rosterEntrant, scratchEntrants, scratchRosterChanges, sport80Diff, type Sport80Diff, type RosterChanges } from './lib/scheduleRosterDiff';
import { addedNote, sport80Changes, withdrawnNote } from './lib/scheduleChanges';
import { labelOf, ownTimesLabel, publishedSchedule } from './lib/schedulePublishing';
import { meetPageUrl } from './scrapers/parse/entries';
import { bytesToBase64 } from './lib/base64';
import { withoutSuppressedEdits } from './lib/suppression';
import { EXPORT_CONTENT_TYPES, exportFileName, scheduleCsv, scheduleWorkbook } from './lib/scheduleExport';
import {
  baseVersionValidator,
  builderEditValidator,
  builderOptionsValidator,
  checkBuilderEdits,
  checkBuilderOptions,
  defaultBuilderOptions,
  scheduleBaseValidator,
  type BuilderEdit,
  type BuilderOptions,
  type BuilderWork,
  type ScheduleBase,
} from './lib/scheduleBuilderOptions';
import { DAY_MS, HOUR_MS } from './lib/dates';

export const MAX_DRAFTS_PER_USER = 50;
export const LOAD_COOLDOWN_MS = 10 * 60 * 1000;
export const SIGNED_OUT_LOADS_PER_HOUR = 30;
export const USER_LOADS_PER_HOUR = 10;
export const LOAD_LOG_RETENTION_MS = DAY_MS;
export const SIGNED_OUT_SEARCHES_PER_HOUR = 60;
export const USER_SEARCHES_PER_HOUR = 20;
const COOLDOWN_CLAIMS_READ = 50;
const LOAD_LOG_PRUNE_BATCH = 20;

export const NOT_PUBLISHED = "This meet's schedule is no longer published. Open it again to start from what's on MeetCal now.";

export async function requireMeet(ctx: QueryCtx, meet: string) {
  requireNonEmpty('meet', meet);
  const row = await meetByName(ctx, meet);
  if (!row) throw apiError(404, 'meet not found');
  return row;
}

export function checked(options: BuilderOptions, edits: readonly BuilderEdit[], base: ScheduleBase = 'entries'): void {
  checkBuilderEdits(edits);
  if (base === 'entries') checkBuilderOptions(options);
}

async function revisionOf(ctx: QueryCtx, meet: string): Promise<Doc<'schedule_revisions'> | null> {
  return ctx.db
    .query('schedule_revisions')
    .withIndex('by_meet', (q) => q.eq('meet', meet))
    .first();
}

const versionOf = (revision: Doc<'schedule_revisions'> | null): string | null => (revision ? String(revision.revision) : null);

export async function scheduleVersion(ctx: QueryCtx, meet: string): Promise<string | null> {
  return versionOf(await revisionOf(ctx, meet));
}

export const STALE_BASE = "Someone else published this meet's schedule since you opened it. Open it again to see their changes.";

export async function checkedVersion(ctx: QueryCtx, meet: string, baseVersion: string | null | undefined) {
  const current = await scheduleVersion(ctx, meet);
  if ((baseVersion ?? null) !== current) throw apiError(409, STALE_BASE);
  return current;
}

type MeetDates = Pick<Doc<'meets'>, 'name' | 'startDate' | 'endDate'>;

export type PublishedMeet = { version: string | null; options: BuilderOptions; base: PublishedBase; diff: Sport80Diff; checkedAt: number | null };

async function publishedMeetFrom(ctx: QueryCtx, meet: MeetDates, roster: RosterAthlete[]): Promise<PublishedMeet | null> {
  if (!roster.some(hasSession)) return null;
  const rows = await sessionDocs(ctx, meet.name);
  const check = await ctx.db
    .query('sport80_entrant_checks')
    .withIndex('by_meet', (q) => q.eq('meet', meet.name))
    .first();
  const sport80 = check
    ? await sport80EntrantDocs(ctx, meet.name)
    : null;
  const revision = await revisionOf(ctx, meet.name);
  const base = { rows, roster, sport80 };
  return { version: versionOf(revision), options: revision?.options ?? publishedOptions(rows, meet), base, diff: sport80Diff(base), checkedAt: check?.checkedAt ?? null };
}

export async function isPublished(ctx: QueryCtx, meet: string): Promise<boolean> {
  const seated = await ctx.db
    .query('athletes')
    .withIndex('by_meet_and_session', (q) => q.eq('meet', meet).gt('sessionNumber', undefined))
    .first();
  if (seated === null) return false;
  return hasSession(seated) || (await rosterDocs(ctx, meet)).some(hasSession);
}

async function publishedPlatformsOf(ctx: QueryCtx, meet: string): Promise<Set<string>> {
  return publishedPlatforms({ rows: await sessionDocs(ctx, meet), roster: await rosterDocs(ctx, meet) });
}

export async function checkedOn(ctx: QueryCtx, meet: string, base: ScheduleBase, options: BuilderOptions): Promise<void> {
  if (base === 'published') checkBuilderOptions(options, await publishedPlatformsOf(ctx, meet));
}

export async function publishedMeetOf(ctx: QueryCtx, meet: MeetDates): Promise<PublishedMeet | null> {
  return publishedMeetFrom(ctx, meet, await rosterDocs(ctx, meet.name));
}

export type BaseBuild =
  | { base: 'entries'; schedule: BuiltSchedule; published: PublishedMeet | null; changes: RosterChanges }
  | { base: 'published'; schedule: PublishedBuild; published: PublishedMeet; changes: RosterChanges };

const inAnyOrder = (list: readonly unknown[]) => list.map(canonicalJson).sort();

export function previewHashOf({ base, schedule, changes }: BaseBuild): Promise<string> {
  const { rows, placements } = publishedSchedule(schedule);
  const added = changes.add.map((entrant) => rosterFieldsOf(entrant));
  return sha256Hex(canonicalJson({ base, rows, placements: inAnyOrder(placements), added: inAnyOrder(added), removed: inAnyOrder(changes.remove) }));
}

export async function buildOn(ctx: QueryCtx, meet: MeetDates, base: ScheduleBase, options: BuilderOptions, sent: readonly BuilderEdit[]): Promise<BaseBuild> {
  const edits = await withoutSuppressedEdits(ctx, meet.name, sent);
  const roster = await rosterDocs(ctx, meet.name);
  const published = await publishedMeetFrom(ctx, meet, roster);
  if (base === 'entries') {
    if (!published) return { base, schedule: buildSchedule(roster.map(rosterEntrant), options, edits), published, changes: NO_ROSTER_CHANGES };
    return { base, schedule: buildSchedule(scratchEntrants(published.base, published.diff), options, edits), published, changes: scratchRosterChanges(published.base, published.diff) };
  }
  if (!published) throw apiError(409, NOT_PUBLISHED);
  checkBuilderOptions(options, publishedPlatforms(published.base));
  const schedule = buildFromPublished(published.base, published.diff, options, edits);
  return { base, schedule, published, changes: rosterChangesOf(published.diff, schedule) };
}

async function publishedSummaryOf(ctx: QueryCtx, meet: MeetDates, revision: Doc<'schedule_revisions'> | null): Promise<{ version: string | null; options: BuilderOptions; source: ReturnType<typeof workOf> | null } | null> {
  if (!(await isPublished(ctx, meet.name))) return null;
  const options = revision?.options ?? publishedOptions(await sessionDocs(ctx, meet.name), meet);
  return { version: versionOf(revision), options, source: revision?.edits ? workOf({ ...revision, options, edits: revision.edits }) : null };
}

export const defaults = query({
  args: { meet: v.string() },
  handler: async (ctx, { meet }) => {
    const row = await requireMeet(ctx, meet);
    const revision = await revisionOf(ctx, row.name);
    return {
      meet: row.name,
      startDate: row.startDate,
      endDate: row.endDate,
      timeZone: row.timeZone,
      status: row.status,
      options: defaultBuilderOptions(row),
      sport80Link: row.sourceId === undefined ? null : meetPageUrl(row.sourceId),
      version: versionOf(revision),
      published: await publishedSummaryOf(ctx, row, revision),
    };
  },
});

export function withGroupLabels({ athletes, sessions, warnings }: BuiltSchedule) {
  return {
    athletes,
    warnings,
    sessions: sessions.map((session) => ({ ...session, groups: session.groups.map((group) => ({ ...group, label: labelOf(group), ownTimes: ownTimesLabel(session, group) })) })),
  };
}

export const preview = query({
  args: { meet: v.string(), options: builderOptionsValidator, edits: v.array(builderEditValidator), base: v.optional(scheduleBaseValidator) },
  handler: async (ctx, { meet, options, edits, base }) => {
    checked(options, edits, base);
    const row = await requireMeet(ctx, meet);
    const built = await buildOn(ctx, row, base ?? 'entries', options, edits);
    const board = { ...withGroupLabels(built.schedule), previewHash: await previewHashOf(built) };
    if (built.base === 'entries') return board;
    return { ...board, changes: sport80Changes(built.schedule, built.published.checkedAt, options.separateAgeGroups, built.changes.add.length) };
  },
});

export const changes = query({
  args: { meet: v.string() },
  handler: async (ctx, { meet }) => {
    const row = await requireMeet(ctx, meet);
    const published = await publishedMeetOf(ctx, row);
    if (!published) return { checkedAt: null, added: [], withdrawn: [], addedNote: addedNote(0, 0), withdrawnNote: withdrawnNote(0, 0, 0) };
    return sport80Changes(buildFromPublished(published.base, published.diff, published.options), published.checkedAt, published.options.separateAgeGroups);
  },
});

export const exportFile = query({
  args: {
    meet: v.string(),
    options: builderOptionsValidator,
    edits: v.array(builderEditValidator),
    base: v.optional(scheduleBaseValidator),
    format: v.union(v.literal('csv'), v.literal('xlsx')),
  },
  handler: async (ctx, { meet, options, edits, base, format }) => {
    checked(options, edits, base);
    const row = await requireMeet(ctx, meet);
    const { schedule } = await buildOn(ctx, row, base ?? 'entries', options, edits);
    const fileName = exportFileName(row.name, format);
    if (format === 'csv') return { fileName, contentType: EXPORT_CONTENT_TYPES.csv, encoding: 'utf8' as const, content: scheduleCsv(schedule) };
    return { fileName, contentType: EXPORT_CONTENT_TYPES.xlsx, encoding: 'base64' as const, content: bytesToBase64(scheduleWorkbook(schedule)) };
  },
});

async function draftOf(ctx: QueryCtx, userId: string, meet: string) {
  return ctx.db
    .query('schedule_drafts')
    .withIndex('by_userId_and_meet', (q) => q.eq('userId', userId).eq('meet', meet))
    .first();
}

export const expectedDraftValidator = v.optional(v.union(v.number(), v.null()));
export const REFRESH_BUILDER = 'Open Schedule Builder in a new tab before saving, deleting or publishing. Keep this tab open for your edits.';

function draftRevision(row: Doc<'schedule_drafts'> | null) {
  return row && ('deletedAt' in row ? row.deletedAt : row.updatedAt);
}

export async function checkedDraft(ctx: QueryCtx, userId: string, meet: string, expected: number | null | undefined) {
  const row = await draftOf(ctx, userId, meet);
  if (expected === undefined) {
    if (row?.revisionChecked) throw apiError(409, REFRESH_BUILDER);
    return row;
  }
  if (draftRevision(row) !== expected) throw apiError(409, 'Your saved draft changed or was deleted. Reopen this meet to check it before continuing.', { code: 'draft_changed' });
  return row;
}

export function sameWork(a: BuilderWork, b: BuilderWork): boolean {
  return canonicalJson(workOf(a)) === canonicalJson(workOf(b));
}

function workOf({ options, edits, base, baseVersion }: BuilderWork) {
  return { options, edits, basis: { base: base ?? 'entries', baseVersion: baseVersion ?? null } };
}

function activeDrafts(ctx: QueryCtx, userId: string) {
  return ctx.db
    .query('schedule_drafts')
    .withIndex('by_userId_and_updatedAt', (q) => q.eq('userId', userId).gte('updatedAt', 0))
    .order('desc')
    .take(MAX_DRAFTS_PER_USER);
}

export const drafts = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await activeDrafts(ctx, userId);
    return rows.flatMap((row) => 'updatedAt' in row ? [{ meet: row.meet, updatedAt: row.updatedAt }] : []);
  },
});

export const draft = query({
  args: { meet: v.string(), withRevision: v.optional(v.boolean()) },
  handler: async (ctx, { meet, withRevision }) => {
    const userId = await requireUserId(ctx);
    requireNonEmpty('meet', meet);
    const row = await draftOf(ctx, userId, meet);
    const saved = row && 'updatedAt' in row ? { meet: row.meet, ...workOf(row), updatedAt: row.updatedAt } : null;
    return withRevision ? { saved, revision: draftRevision(row) } : saved;
  },
});

export const saveDraft = mutation({
  args: {
    meet: v.string(),
    options: builderOptionsValidator,
    edits: v.array(builderEditValidator),
    base: v.optional(scheduleBaseValidator),
    baseVersion: v.optional(baseVersionValidator),
    expectedDraft: expectedDraftValidator,
  },
  handler: async (ctx, { meet, options, edits: sent, base, baseVersion, expectedDraft }) => {
    const userId = await requireUserId(ctx);
    checked(options, sent, base);
    const edits = await withoutSuppressedEdits(ctx, meet, sent);
    const row = await requireMeet(ctx, meet);
    const revisionChecked = expectedDraft !== undefined;
    if (revisionChecked) await checkedVersion(ctx, row.name, baseVersion);
    await checkedOn(ctx, row.name, base ?? 'entries', options);
    const stored = await draftOf(ctx, userId, row.name);
    const alreadySaved = stored && 'updatedAt' in stored && sameWork(stored, { options, edits, base, baseVersion });
    if (alreadySaved && revisionChecked) {
      if (!stored.revisionChecked) await ctx.db.patch(stored._id, { revisionChecked });
      return { meet: row.name, updatedAt: stored.updatedAt };
    }
    const existing = await checkedDraft(ctx, userId, row.name, expectedDraft);
    if ((!existing || 'deletedAt' in existing) && (await activeDrafts(ctx, userId)).length >= MAX_DRAFTS_PER_USER) {
      throw apiError(429, `at most ${MAX_DRAFTS_PER_USER} saved schedules; delete one first`, { max: MAX_DRAFTS_PER_USER });
    }
    const updatedAt = Math.max(Date.now(), (draftRevision(existing) ?? 0) + 1);
    const saved = { userId, meet: row.name, options, edits, base: base ?? 'entries', baseVersion: baseVersion ?? null, updatedAt, revisionChecked };
    if (existing) await ctx.db.replace(existing._id, saved);
    else await ctx.db.insert('schedule_drafts', saved);
    return { meet: row.name, updatedAt };
  },
});

export const deleteDraft = mutation({
  args: { meet: v.string(), expectedDraft: expectedDraftValidator },
  handler: async (ctx, { meet, expectedDraft }) => {
    const userId = await requireUserId(ctx);
    requireNonEmpty('meet', meet);
    const existing = await checkedDraft(ctx, userId, meet, expectedDraft);
    if (!existing || 'deletedAt' in existing) return { deleted: false };
    await ctx.db.replace(existing._id, { userId, meet, deletedAt: Math.max(Date.now(), existing.updatedAt + 1), revisionChecked: expectedDraft !== undefined });
    return { deleted: true };
  },
});

type HourlyAllowance = { max: number; busy: string };

function loadAllowance(userId: string | undefined): HourlyAllowance {
  return userId === undefined
    ? { max: SIGNED_OUT_LOADS_PER_HOUR, busy: 'MeetCal is loading many meets right now; sign in or try again in a few minutes' }
    : { max: USER_LOADS_PER_HOUR, busy: `you can load ${USER_LOADS_PER_HOUR} meets an hour; try again later` };
}

function searchAllowance(userId: string | undefined): HourlyAllowance {
  return userId === undefined
    ? { max: SIGNED_OUT_SEARCHES_PER_HOUR, busy: 'MeetCal is searching Sport80 a lot right now; sign in or try again in a few minutes' }
    : { max: USER_SEARCHES_PER_HOUR, busy: `you can search Sport80 ${USER_SEARCHES_PER_HOUR} times an hour; try again later` };
}

function refuseOver(allowance: HourlyAllowance, used: number) {
  if (used >= allowance.max) throw apiError(429, allowance.busy, { max: allowance.max });
}

export const claimLoad = internalMutation({
  args: { eventId: v.string(), userId: v.optional(v.string()) },
  handler: async (ctx, { eventId, userId }): Promise<{ recentMeet: string; loadedAt: number } | { claim: Id<'schedule_builder_loads'> }> => {
    if (userId !== undefined) await refuseDeletedUser(ctx, userId);
    const now = Date.now();
    const stale = await ctx.db
      .query('schedule_builder_loads')
      .withIndex('by_loadedAt', (q) => q.lt('loadedAt', now - LOAD_LOG_RETENTION_MS))
      .take(LOAD_LOG_PRUNE_BATCH);
    for (const row of stale) await ctx.db.delete(row._id);
    const recent = await ctx.db
      .query('schedule_builder_loads')
      .withIndex('by_eventId_and_loadedAt', (q) => q.eq('eventId', eventId).gt('loadedAt', now - LOAD_COOLDOWN_MS))
      .order('desc')
      .take(COOLDOWN_CLAIMS_READ);
    const finished = recent.find((row) => row.meet !== '');
    if (finished) return { recentMeet: finished.meet, loadedAt: finished.loadedAt };
    const allowance = loadAllowance(userId);
    const lastHour = await ctx.db
      .query('schedule_builder_loads')
      .withIndex('by_userId_and_loadedAt', (q) => q.eq('userId', userId).gt('loadedAt', now - HOUR_MS))
      .take(allowance.max);
    refuseOver(allowance, lastHour.length);
    return { claim: await ctx.db.insert('schedule_builder_loads', { eventId, meet: '', loadedAt: now, userId }) };
  },
});

export const finishLoad = internalMutation({
  args: { claim: v.id('schedule_builder_loads'), meet: v.string() },
  handler: async (ctx, { claim, meet }): Promise<number> => {
    const loadedAt = Date.now();
    if (await ctx.db.get(claim)) await ctx.db.patch(claim, { meet, loadedAt });
    return loadedAt;
  },
});

export const claimSearch = internalMutation({
  args: { userId: v.optional(v.string()) },
  handler: async (ctx, { userId }) => {
    if (userId !== undefined) await refuseDeletedUser(ctx, userId);
    const now = Date.now();
    const stale = await ctx.db
      .query('schedule_builder_searches')
      .withIndex('by_searchedAt', (q) => q.lt('searchedAt', now - LOAD_LOG_RETENTION_MS))
      .take(LOAD_LOG_PRUNE_BATCH);
    for (const row of stale) await ctx.db.delete(row._id);
    const allowance = searchAllowance(userId);
    const lastHour = await ctx.db
      .query('schedule_builder_searches')
      .withIndex('by_userId_and_searchedAt', (q) => q.eq('userId', userId).gt('searchedAt', now - HOUR_MS))
      .take(allowance.max);
    refuseOver(allowance, lastHour.length);
    await ctx.db.insert('schedule_builder_searches', { searchedAt: now, userId });
  },
});
