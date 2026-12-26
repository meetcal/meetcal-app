import type { GenericId } from 'convex/values';
import { internal } from '../../convex/_generated/api';
import type { QueryCtx } from '../../convex/_generated/server';
import schema from '../../convex/schema';
import { computeHistory, summaryOf } from '../../convex/lib/history';
import { INTERNAL_VIEW_PREFIXES, parseViewKey, SEARCH_SHARD_SIZES_VIEW, viewDependencies } from '../../convex/lib/viewKeys';
import { readFreshView } from '../../convex/lib/views';
import { chaosBackend, runAllJobsInScheduledOrder, type ChaosBackend } from './world';

const DERIVED_TABLES: ReadonlySet<string> = new Set([
  'views',
  'view_chunks',
  'view_hints',
  'view_state',
  'data_versions',
  'athlete_history',
  'athlete_summary',
  'search_shard_pending',
  'cron_status',
]);

const SOURCE_TABLES = Object.keys(schema.tables).filter((table) => !DERIVED_TABLES.has(table)).sort();

type SourceTableName = keyof typeof schema.tables;

const isSourceTable = (table: string): table is SourceTableName => table in schema.tables && !DERIVED_TABLES.has(table);

const SHADOW_REBUILD_MAX_JOBS = 500;

const REBUILD_SCRATCH_PREFIX = 'rebuild|';

type StoredView = { key: string; text: string; meta: string | undefined; fresh: boolean | null };

type SourceRows = Record<string, Record<string, unknown>[]>;

const withoutSystemFields = ({ _id, _creationTime, ...fields }: { _id: GenericId<string>; _creationTime: number } & Record<string, unknown>) => fields;

const sourceRows = async (t: ChaosBackend): Promise<SourceRows> =>
  await t.run(async (ctx) => {
    const rows: SourceRows = {};
    for (const table of SOURCE_TABLES) {
      if (!isSourceTable(table)) continue;
      const stored = await ctx.db.query(table).collect();
      if (stored.length > 0) rows[table] = stored.map(withoutSystemFields);
    }
    return rows;
  });

const DOCUMENT_ID_FIELD = /"id":"[0-9a-z]{32}"/g;

const withDocumentIdsMasked = (text: string) => text.replace(DOCUMENT_ID_FIELD, '"id":"<document id, numbered by insertion order>"');

const VIEWS_READ_AS_MAPS: ReadonlySet<string> = new Set([SEARCH_SHARD_SIZES_VIEW]);

const comparableText = (key: string, text: string) => {
  if (!VIEWS_READ_AS_MAPS.has(key)) return withDocumentIdsMasked(text);
  const entries: unknown = JSON.parse(text);
  if (!Array.isArray(entries)) throw new Error(`${key} is read as a map but does not hold a list of entries`);
  return JSON.stringify(entries.map((entry) => JSON.stringify(entry)).sort());
};

const viewsOf = async (t: ChaosBackend): Promise<Map<string, StoredView>> => {
  const views = await t.run(async (ctx) => {
    const found: { key: string; text: string; meta: string | null; fresh: boolean | null }[] = [];
    for (const header of await ctx.db.query('views').collect()) {
      const chunks = await ctx.db
        .query('view_chunks')
        .withIndex('by_key_index', (q) => q.eq('key', header.key).lt('index', header.chunk_count))
        .collect();
      const internalView = INTERNAL_VIEW_PREFIXES.some((prefix) => header.key.startsWith(prefix));
      const fresh = internalView ? null : (await readFreshView(ctx as unknown as QueryCtx, header.key)) !== null;
      found.push({ key: header.key, text: comparableText(header.key, chunks.map((chunk) => chunk.text).join('')), meta: header.meta ?? null, fresh });
    }
    return found;
  });
  return new Map(views.map((view) => [view.key, { ...view, meta: view.meta ?? undefined }]));
};

export const storedViews = viewsOf;

const rebuildFromScratch = async (rows: SourceRows): Promise<Map<string, StoredView>> => {
  const shadow = chaosBackend();
  await shadow.run(async (ctx) => {
    for (const [table, tableRows] of Object.entries(rows)) {
      if (!isSourceTable(table)) continue;
      for (const row of tableRows) await ctx.db.insert(table, row as never);
    }
  });
  await shadow.action(internal.views.rebuildAll, {});
  await runAllJobsInScheduledOrder(shadow, SHADOW_REBUILD_MAX_JOBS);
  const views = await viewsOf(shadow);
  for (const key of views.keys()) if (key.startsWith(REBUILD_SCRATCH_PREFIX)) views.delete(key);
  return views;
};

export const viewOracle = () => {
  let cached: { fingerprint: string; views: Map<string, StoredView> } | null = null;
  return async (t: ChaosBackend): Promise<Map<string, StoredView>> => {
    const rows = await sourceRows(t);
    const fingerprint = `${new Date(Date.now()).toISOString().slice(0, 10)}${JSON.stringify(rows)}`;
    if (cached?.fingerprint !== fingerprint) cached = { fingerprint, views: await rebuildFromScratch(rows) };
    return cached.views;
  };
};

type HistoryMismatch = { nameKey: string; problem: string };

export const historyMismatches = async (t: ChaosBackend): Promise<HistoryMismatch[]> =>
  await t.run(async (ctx) => {
    const results = await ctx.db.query('lifting_results').collect();
    const expectedKeys = new Set(results.map((row) => row.nameKey ?? ''));
    const histories = await ctx.db.query('athlete_history').collect();
    const summaries = await ctx.db.query('athlete_summary').collect();
    const mismatches: HistoryMismatch[] = [];
    for (const doc of histories) {
      if (!expectedKeys.has(doc.nameKey)) mismatches.push({ nameKey: doc.nameKey, problem: 'a history with no results' });
    }
    for (const doc of summaries) {
      if (!expectedKeys.has(doc.nameKey)) mismatches.push({ nameKey: doc.nameKey, problem: 'a summary with no results' });
    }
    for (const nameKey of [...expectedKeys].sort()) {
      const expected = await computeHistory(ctx as unknown as QueryCtx, nameKey);
      const history = histories.find((doc) => doc.nameKey === nameKey);
      const summary = summaries.find((doc) => doc.nameKey === nameKey);
      if (history?.json !== JSON.stringify(expected)) mismatches.push({ nameKey, problem: 'its history differs from its results' });
      const expectedSummary = summaryOf(expected);
      if (summary?.latest !== expectedSummary.latest || summary.marks !== expectedSummary.marks || summary.sharedName !== expectedSummary.sharedName) {
        mismatches.push({ nameKey, problem: 'its summary differs from its results' });
      }
    }
    return mismatches;
  });

const sameContent = (a: StoredView, b: StoredView) => a.text === b.text && a.meta === b.meta;

const EMPTY_LIST = '[]';

const isRankingOfNobody = (view: StoredView) => parseViewKey(view.key)?.family === 'nat' && view.text === EMPTY_LIST;

const HINT_KINDS_OF_TABLES_ONLY_THEIR_OWN_WRITES_BUILD: ReadonlySet<string> = new Set(['table', 'adaptive']);

const hintIdsOf = (key: string) => (viewDependencies(key)?.hints ?? []).map((hint) => `${hint.kind}|${hint.key}`);

const servedLiveUntilItsTableFirstChanges = (key: string, stored: ReadonlyMap<string, StoredView>) => {
  const hints = viewDependencies(key)?.hints ?? [];
  if (hints.length === 0 || !hints.every((hint) => HINT_KINDS_OF_TABLES_ONLY_THEIR_OWN_WRITES_BUILD.has(hint.kind))) return false;
  const wanted = new Set(hintIdsOf(key));
  return ![...stored.keys()].some((storedKey) => hintIdsOf(storedKey).some((id) => wanted.has(id)));
};

const describeDifference = (view: StoredView, expected: StoredView) =>
  `${view.text.slice(0, 300)} (meta ${String(view.meta)}) != ${expected.text.slice(0, 300)} (meta ${String(expected.meta)})`;

export const freshViewProblems = (stored: ReadonlyMap<string, StoredView>, rebuilt: ReadonlyMap<string, StoredView>) => {
  const problems: string[] = [];
  for (const view of stored.values()) {
    if (view.fresh !== true) continue;
    const expected = rebuilt.get(view.key);
    if (!expected) {
      if (!isRankingOfNobody(view)) problems.push(`${view.key} is served as fresh but a rebuild from scratch has no such view`);
    } else if (!sameContent(view, expected)) {
      problems.push(`${view.key} is served as fresh but differs from a rebuild from scratch: ${describeDifference(view, expected)}`);
    }
  }
  return problems;
};

export const settledViewProblems = (stored: ReadonlyMap<string, StoredView>, rebuilt: ReadonlyMap<string, StoredView>) => {
  const problems = freshViewProblems(stored, rebuilt);
  for (const view of stored.values()) {
    if (view.key.startsWith(REBUILD_SCRATCH_PREFIX)) continue;
    if (view.fresh === false) problems.push(`${view.key} is still stale once every job has run`);
    if (view.fresh !== null) continue;
    const expected = rebuilt.get(view.key);
    if (!expected) problems.push(`${view.key} is kept but a rebuild from scratch has no such view`);
    else if (!sameContent(view, expected)) problems.push(`${view.key} differs from a rebuild from scratch: ${describeDifference(view, expected)}`);
  }
  for (const view of rebuilt.values()) {
    if (stored.has(view.key) || servedLiveUntilItsTableFirstChanges(view.key, stored)) continue;
    problems.push(`${view.key} is built by a rebuild from scratch but missing once every job has run`);
  }
  return problems;
};
