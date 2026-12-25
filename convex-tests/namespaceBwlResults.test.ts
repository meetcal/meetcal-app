import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { federationEventCounts, NAMESPACE_PAGE_SIZE, namespaceBwlResults, namespacedBwlFields } from '../convex/migrations';

type Row = Record<string, unknown>;
type Counts = { renamed: number; unlinked: number; withoutEvent: number };
type Args = { cursor?: string | null; dryRun?: boolean } & Partial<Counts>;

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

const result = (name: string, eventId: string, extra: Row = {}): Row => ({
  eventId,
  meet: `Meet ${eventId}`,
  date: '2026-05-02',
  name,
  nameKey: name.toLowerCase(),
  age: "Women's Senior 71Kg",
  total: 200,
  adaptive: false,
  federation: 'BWL',
  ...extra,
});

const migrate = handlerOf<Args, Counts>(namespaceBwlResults);

function world() {
  return fakeMutationCtx({
    lifting_results: [
      result('Ann Lee', '1049', { lifterId: '20730', lifterMatch: 'history', legacyId: 7 }),
      result('Bo Kim', 'bwl-1050', { lifterId: 'bwl-150', lifterMatch: 'history' }),
      result('Cy Day', 'bwl-1051', { soleLifterId: '30001' }),
      result('Di Fox', ''),
      result('Ann Lee', '1049', { federation: 'USAW', lifterId: '20730', lifterMatch: 'history' }),
    ],
  });
}

describe('the fields a BWL result changes to move to its own id space', () => {
  it('prefixes a raw event id, and clears links to lifters of other federations', () => {
    expect(namespacedBwlFields({ eventId: '1049', lifterId: '20730', lifterMatch: 'history', soleLifterId: '20731' })).toEqual({
      eventId: 'bwl-1049',
      lifterId: undefined,
      lifterMatch: undefined,
      soleLifterId: undefined,
    });
  });

  it('changes nothing on a row already in the BWL id space, or one with no event id', () => {
    expect(namespacedBwlFields({ eventId: 'bwl-1049', lifterId: 'bwl-150', lifterMatch: 'fit', soleLifterId: undefined })).toBeNull();
    expect(namespacedBwlFields({ eventId: '', lifterId: undefined, lifterMatch: undefined, soleLifterId: 'bwl-150' })).toBeNull();
  });
});

describe('namespaceBwlResults', () => {
  it('moves BWL results to bwl- event ids, unlinks them from other federations’ lifters, queues relinks, rewrites every BWL name’s history, and counts each change', async () => {
    const store = world();
    expect(await migrate(store.ctx, {})).toEqual({ renamed: 1, unlinked: 2, withoutEvent: 1 });
    const rows = store.rows('lifting_results');
    expect(rows.map((row) => [row.federation, row.eventId, row.lifterId ?? null, row.soleLifterId ?? null])).toEqual([
      ['BWL', 'bwl-1049', null, null],
      ['BWL', 'bwl-1050', 'bwl-150', null],
      ['BWL', 'bwl-1051', null, null],
      ['BWL', '', null, null],
      ['USAW', '1049', '20730', null],
    ]);
    expect(rows[0]).not.toHaveProperty('lifterMatch');
    expect(rows[0]).toHaveProperty('legacyId', 7);
    expect(store.rows('lifter_relinks').map((row) => row.nameKey).sort()).toEqual(['ann lee', 'cy day']);
    expect(store.rows('athlete_history').map((row) => row.nameKey).sort()).toEqual(['ann lee', 'bo kim', 'cy day', 'di fox']);
    expect(store.rows('data_versions')).toEqual([expect.objectContaining({ table: 'lifting_results' })]);
    expect(store.scheduled.map((call) => call.name)).toEqual(['views:refresh']);
  });

  it('counts the same changes on a dry run and writes nothing', async () => {
    const store = world();
    const before = store.rows('lifting_results');
    expect(await migrate(store.ctx, { dryRun: true })).toEqual({ renamed: 1, unlinked: 2, withoutEvent: 1 });
    expect(store.rows('lifting_results')).toEqual(before);
    expect(store.rows('lifter_relinks')).toEqual([]);
    expect(store.rows('athlete_history')).toEqual([]);
    expect(store.rows('data_versions')).toEqual([]);
  });

  it('schedules the next page with the counts so far after a full page, and finishes on the last', async () => {
    const store = fakeMutationCtx({ lifting_results: Array.from({ length: NAMESPACE_PAGE_SIZE + 1 }, (_, i) => result(`Lifter ${i}`, String(2000 + i))) });
    const first = await migrate(store.ctx, { dryRun: true });
    expect(first).toEqual({ renamed: NAMESPACE_PAGE_SIZE, unlinked: 0, withoutEvent: 0 });
    expect(store.scheduled).toEqual([{ name: 'migrations:namespaceBwlResults', delayMs: 0, args: expect.objectContaining({ ...first, dryRun: true }) }]);
    const next = store.scheduled[0]!.args as Args;
    expect(await migrate(store.ctx, next)).toEqual({ renamed: NAMESPACE_PAGE_SIZE + 1, unlinked: 0, withoutEvent: 0 });
    expect(store.scheduled).toHaveLength(1);
  });
});

describe('the summaries written before BWL was hidden', () => {
  it('lose their BWL rows even where the migration changes no field of them', async () => {
    const store = fakeMutationCtx({
      lifting_results: [result('Di Fox', 'bwl-1052'), result('Di Fox', '1060', { federation: 'USAW', meet: 'USA Open', total: 180 })],
      athlete_summary: [{ nameKey: 'di fox', latest: 'stale', marks: 'stale' }],
    });
    expect(await migrate(store.ctx, {})).toEqual({ renamed: 0, unlinked: 0, withoutEvent: 0 });
    const [summary] = store.rows('athlete_summary');
    expect(summary?.latest).toContain('USA Open');
    expect(summary?.latest).not.toContain('Meet bwl-1052');
  });
});

describe('federationEventCounts', () => {
  it("counts each event's rows and legacy rows of one federation", async () => {
    const store = world();
    const counts = await handlerOf<{ federation: string; cursor?: string | null }, { events: Record<string, unknown>; isDone: boolean }>(federationEventCounts)(store.ctx, {
      federation: 'BWL',
    });
    expect(counts.isDone).toBe(true);
    expect(counts.events).toEqual({
      '1049': { meet: 'Meet 1049', rows: 1, legacy: 1 },
      'bwl-1050': { meet: 'Meet bwl-1050', rows: 1, legacy: 0 },
      'bwl-1051': { meet: 'Meet bwl-1051', rows: 1, legacy: 0 },
      '': { meet: 'Meet ', rows: 1, legacy: 0 },
    });
  });
});
