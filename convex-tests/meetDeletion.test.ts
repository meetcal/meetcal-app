import { deleteMeets } from '../convex/ingest';
import schema from '../convex/schema';
import { meetViewsPrefix } from '../convex/lib/viewKeys';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';

const MEET = 'Rose City Open';
const SIBLING = 'Rose City Open II';
const EVENT = '15084';
const entriesUrl = (event: string) => `https://usaweightlifting.sport80.com/public/events/${event}/entries/1`;

type Row = Record<string, unknown>;

const meetRow = (name: string, sourceId?: string, extra: Row = {}): Row => ({
  name,
  status: 'upcoming',
  startDate: '2026-12-30',
  endDate: '2026-12-31',
  federation: 'USAW',
  ...(sourceId ? { sourceId } : {}),
  ...extra,
});

const rowsOf = (meet: string, sourceId: string) => ({
  entry_targets: [{ label: `${meet} on Sport80`, url: entriesUrl(sourceId) }],
  meets: [meetRow(meet, sourceId)],
  athletes: [{ meet, name: 'Ann' }, { meet, name: 'Bo' }],
  session_schedule: [{ meet, sessionId: 1 }, { meet, sessionId: 2 }, { meet, sessionId: 3 }],
  schedule_drafts: [{ meet, userId: 'ann' }, { meet, userId: 'bo' }],
  schedule_publications: [{ meet, userId: 'ann', status: 'pending' }],
  schedule_revisions: [{ meet, revision: 4 }],
  schedule_builder_loads: [{ meet, eventId: sourceId, loadedAt: 1 }, { meet, eventId: sourceId, loadedAt: 2 }],
  sport80_entrants: [{ meet, name: 'Ann' }],
  sport80_entrant_checks: [{ meet, checkedAt: 1, count: 1 }],
  meet_organizers: [{ meet, userId: 'ann' }],
  saved_sessions: [{ meet, userId: 'bo', sessionId: 's1' }, { meet, userId: 'cy', sessionId: 's1' }],
  meet_result_titles: [{ meet, title: `${meet} Finals` }],
  views: [{ key: `${meetViewsPrefix(meet)}schedule` }, { key: `${meetViewsPrefix(meet)}session|1` }],
  view_chunks: [{ key: `${meetViewsPrefix(meet)}schedule`, index: 0 }, { key: `${meetViewsPrefix(meet)}schedule`, index: 1 }, { key: `${meetViewsPrefix(meet)}session|1`, index: 0 }],
});

const COUNTS = {
  entry_targets: 1,
  meets: 1,
  athletes: 2,
  session_schedule: 3,
  schedule_drafts: 2,
  schedule_publications: 1,
  schedule_revisions: 1,
  schedule_builder_loads: 2,
  sport80_entrants: 1,
  sport80_entrant_checks: 1,
  meet_organizers: 1,
  saved_sessions: 2,
  meet_result_titles: 1,
  views: 2,
  view_chunks: 3,
};

const TABLES = Object.keys(COUNTS) as (keyof typeof COUNTS)[];

const RESULTS = {
  lifting_results: [{ meet: MEET, name: 'Ann', total: 200 }],
  athlete_history: [{ nameKey: 'ann', json: '[]' }],
  athlete_summary: [{ nameKey: 'ann', latest: '{}', marks: '{}' }],
};

type Args = { meets: string | string[]; dryRun?: boolean };
type Answer = { dryRun: boolean; deleted: typeof COUNTS; meets: { meet: string; deleted: typeof COUNTS }[] };
const run = handlerOf<Args, Answer>(deleteMeets);

function world() {
  const [doomed, kept] = [rowsOf(MEET, EVENT), rowsOf(SIBLING, '15085')];
  return fakeMutationCtx({ ...RESULTS, ...Object.fromEntries(TABLES.map((table) => [table, [...doomed[table], ...kept[table]]])) });
}

type Store = ReturnType<typeof world>;
const stored = (store: Store, tables: readonly string[]) => Object.fromEntries(tables.map((table) => [table, store.rows(table)]));

describe('deleting a meet', () => {
  it('deletes every upcoming-meet row of the named meet, and leaves other meets and all results', async () => {
    const store = world();
    expect(await run(store.ctx, { meets: MEET, dryRun: false })).toEqual({ dryRun: false, deleted: COUNTS, meets: [{ meet: MEET, deleted: COUNTS }] });
    expect(stored(store, TABLES)).toEqual(rowsOf(SIBLING, '15085'));
    expect(stored(store, Object.keys(RESULTS))).toEqual(RESULTS);
  });

  it('only counts unless told otherwise', async () => {
    const store = world();
    const before = stored(store, TABLES);
    expect(await run(store.ctx, { meets: [MEET] })).toEqual({ dryRun: true, deleted: COUNTS, meets: [{ meet: MEET, deleted: COUNTS }] });
    expect(stored(store, TABLES)).toEqual(before);
    expect(store.rows('view_hints')).toEqual([]);
    expect(store.scheduled).toEqual([]);
  });

  it('totals several meets and counts a meet named twice once', async () => {
    const store = world();
    const answer = await run(store.ctx, { meets: [MEET, SIBLING, MEET], dryRun: false });
    expect(answer.meets.map(({ meet }) => meet)).toEqual([MEET, SIBLING]);
    expect(answer.deleted).toEqual(Object.fromEntries(TABLES.map((table) => [table, 2 * COUNTS[table]])));
    expect(TABLES.flatMap((table) => store.rows(table))).toEqual([]);
  });

  it('marks the meet and the club list stale so the indexes drop the meet', async () => {
    const store = world();
    await run(store.ctx, { meets: MEET, dryRun: false });
    expect(store.rows('view_hints').map((hint) => [hint.kind, hint.key])).toEqual([['meet', MEET], ['table', 'athletes']]);
    expect(store.rows('data_versions').map((row) => row.table)).toEqual(['meets', 'athletes', 'session_schedule', 'lifting_results']);
    expect(store.scheduled.map((job) => job.name)).toEqual(['views:refresh']);
  });

  it('clears what an earlier delete of only the meet row left behind', async () => {
    const store = fakeMutationCtx({ athletes: [{ meet: MEET, name: 'Ann' }], entry_targets: [{ label: MEET, url: entriesUrl(EVENT) }] });
    expect((await run(store.ctx, { meets: MEET, dryRun: false })).deleted).toMatchObject({ meets: 0, athletes: 1, entry_targets: 1 });
    expect([...store.rows('athletes'), ...store.rows('entry_targets')]).toEqual([]);
  });

  it("keeps the entries target of another event that shares the meet's title", async () => {
    const target = { label: MEET, url: entriesUrl('16000') };
    const store = fakeMutationCtx({ meets: [meetRow(MEET, EVENT)], entry_targets: [target] });
    expect((await run(store.ctx, { meets: MEET, dryRun: false })).deleted).toMatchObject({ meets: 1, entry_targets: 0 });
    expect(store.rows('entry_targets')).toEqual([target]);
  });

  it.each([
    ['kept when only its title is that of the finished meet', undefined, 0],
    ["deleted when the finished meet is its event's", EVENT, 1],
  ])('has the entries target of a finished meet %s', async (_what, sourceId, deleted) => {
    const finished = meetRow(MEET, sourceId, { status: 'completed', startDate: '2026-12-01', endDate: '2026-12-02' });
    const store = fakeMutationCtx({ meets: [finished], entry_targets: [{ label: MEET, url: entriesUrl(EVENT) }] });
    expect((await run(store.ctx, { meets: MEET, dryRun: false })).deleted).toMatchObject({ meets: 1, entry_targets: deleted });
  });

  it('matches a target whose URL is no entries page by its label, so it never blocks another deletion', async () => {
    const unreadable = (label: string) => ({ label, url: `https://example.com/${label}` });
    const store = fakeMutationCtx({ meets: [meetRow(MEET, EVENT)], entry_targets: [unreadable(MEET), unreadable(SIBLING)] });
    expect((await run(store.ctx, { meets: MEET, dryRun: false })).deleted.entry_targets).toBe(1);
    expect(store.rows('entry_targets')).toEqual([unreadable(SIBLING)]);
  });

  it("keeps the link from another meet to results under the deleted meet's title", async () => {
    const link = { meet: 'Nationals', title: MEET };
    const store = fakeMutationCtx({ meets: [meetRow(MEET)], meet_result_titles: [link] });
    await run(store.ctx, { meets: MEET, dryRun: false });
    expect(store.rows('meet_result_titles')).toEqual([link]);
  });

  it('refuses a name nothing is stored for, and an empty list', async () => {
    await expect(run(world().ctx, { meets: [MEET, 'Rose City Opne'] })).rejects.toThrow('nothing is stored for a meet named "Rose City Opne"');
    await expect(run(world().ctx, { meets: [] })).rejects.toThrow('name at least one meet');
  });

  it('refuses a blank name, which is what an unfinished builder claim is stored under', async () => {
    const claim = { meet: '', eventId: '9', loadedAt: 1 };
    const store = fakeMutationCtx({ meets: [meetRow(MEET, EVENT)], schedule_builder_loads: [claim] });
    for (const blank of ['', ' ']) await expect(run(store.ctx, { meets: [MEET, blank], dryRun: false })).rejects.toThrow('meet is required');
    expect(store.rows('schedule_builder_loads')).toEqual([claim]);
    expect(store.rows('meets')).toHaveLength(1);
  });

  it('covers every table with a meet field, apart from results, rankings and the write order of saved sessions', () => {
    const KEPT = ['intl_rankings', 'lifting_results', 'saved_session_resets', 'wch_result_files'];
    const holdsMeet = Object.entries(schema.tables).flatMap(([table, { validator }]) => (validator.kind === 'object' && 'meet' in validator.fields ? [table] : []));
    expect(holdsMeet.filter((table) => !Object.hasOwn(COUNTS, table)).sort()).toEqual(KEPT);
  });
});
