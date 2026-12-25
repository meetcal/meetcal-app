import { getFunctionName } from 'convex/server';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { eventDateOutliers, resultDateOutliers, resultDatePage } from '../convex/resultDateChecks';
import { resultDateMatches, rowMatches } from '../convex/resultMatches';
import { duplicateMeet, meetCandidates } from '../convex/lib/resultDates';

type Row = Record<string, unknown>;

const result = (name: string, eventId: string, meet: string, date: string, extra: Row = {}): Row => ({
  eventId,
  meet,
  date,
  name,
  nameKey: name.toLowerCase(),
  age: "Open Men's 89kg",
  adaptive: false,
  federation: 'USAW',
  snatchBest: 90,
  cjBest: 110,
  total: 200,
  ...extra,
});

function actionCtx(store: ReturnType<typeof fakeMutationCtx>) {
  const queries: Record<string, unknown> = {
    'resultDateChecks:resultDatePage': resultDatePage,
    'resultDateChecks:eventDateOutliers': eventDateOutliers,
    'resultMatches:rowMatches': rowMatches,
  };
  const ctx = {
    runQuery: (ref: unknown, args: unknown) => handlerOf(queries[getFunctionName(ref as never)])(store.ctx, args),
    runAction: (ref: unknown, args: unknown) => {
      expect(getFunctionName(ref as never)).toBe('resultDateChecks:resultDateOutliers');
      return handlerOf(resultDateOutliers)(ctx, args);
    },
  };
  return ctx;
}

describe('resultDateMatches (#669)', () => {
  it('ranks the meets that hold the same lifters, by same results, then lifters', () => {
    const match = (eventId: string, sameResult: boolean) => ({ id: `lifting_results:${eventId}` as never, eventId, meet: `Meet ${eventId}`, date: '2024-05-11', sameResult });
    const rows = [[match('1', true), match('1', false), match('2', false)], [match('1', true)], [match('2', false)], []];
    const candidates = meetCandidates(rows, () => true);
    expect(candidates).toEqual([
      { eventId: '1', meet: 'Meet 1', lifters: 2, sameResults: 2, trustedSameResults: 2 },
      { eventId: '2', meet: 'Meet 2', lifters: 2, sameResults: 0, trustedSameResults: 0 },
    ]);
    expect(duplicateMeet(2, candidates)).toEqual({ eventId: '1', meet: 'Meet 1' });
    expect(duplicateMeet(3, candidates)).toBeNull();
    expect(duplicateMeet(0, [])).toBeNull();
    const untrusted = meetCandidates(rows, (m) => m.eventId !== '1');
    expect(untrusted[0]).toEqual({ eventId: '1', meet: 'Meet 1', lifters: 2, sameResults: 2, trustedSameResults: 0 });
    expect(duplicateMeet(2, untrusted)).toBeNull();
    const copies = ['0', '1', '2', '3'].map((eventId) => match(eventId, true));
    const ranked = meetCandidates([copies, copies], (m) => m.eventId === '3');
    expect(ranked[0]).toMatchObject({ eventId: '3', trustedSameResults: 2 });
    expect(duplicateMeet(2, ranked)).toEqual({ eventId: '3', meet: 'Meet 3' });
  });

  it('names the meet that already holds every row of a misfiled cluster, and leaves a cluster with no copy elsewhere undecided', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Jan A', '6706', 'Wicked Wintah Warmah', '2025-01-18'),
        result('Jan B', '6706', 'Wicked Wintah Warmah', '2025-01-18'),
        result('May A', '6706', 'Wicked Wintah Warmah', '2024-05-11'),
        result('May B', '6706', 'Wicked Wintah Warmah', '2024-05-11', { total: 210 }),
        result('May A', '7100', 'Spring Fling', '2024-05-11'),
        result('May B', '7100', 'Spring Fling', '2024-05-12', { total: 210 }),
        result('May A', '7200', 'Other Meet', '2024-05-15', { total: 150 }),
        result('Jan A', '7300', 'Far Meet', '2025-02-01'),
      ],
    });
    const answer = await handlerOf<Record<string, never>, { clusters: Row[]; unread: unknown[] }>(resultDateMatches)(actionCtx(store), {});
    expect(answer.unread).toEqual([]);
    expect(answer.clusters).toEqual([
      {
        eventId: '6706',
        meet: 'Wicked Wintah Warmah',
        first: '2024-05-11',
        last: '2024-05-11',
        rows: 2,
        anchored: false,
        duplicateOf: { eventId: '7100', meet: 'Spring Fling' },
        candidates: [
          { eventId: '7100', meet: 'Spring Fling', lifters: 2, sameResults: 2, trustedSameResults: 2 },
          { eventId: '7200', meet: 'Other Meet', lifters: 1, sameResults: 0, trustedSameResults: 0 },
        ],
        ids: [expect.any(String), expect.any(String)],
      },
      { eventId: '6706', meet: 'Wicked Wintah Warmah', first: '2025-01-18', last: '2025-01-18', rows: 2, anchored: false, duplicateOf: null, candidates: [], ids: [expect.any(String), expect.any(String)] },
    ]);
  });

  it('never takes a copy whose own date is unreadable', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Own A', '1', 'Alpha', '2023-01-18'),
        result('Own B', '1', 'Alpha', '2023-01-19'),
        result('June A', '1', 'Alpha', '2023-06-28'),
        result('Own C', '2', 'Beta', '2023-06-30'),
        result('June A', '2', 'Beta', '2023-06-31'),
      ],
    });
    const answer = await handlerOf<Record<string, never>, { clusters: { eventId: string; first: string; duplicateOf: unknown; candidates: unknown[] }[] }>(resultDateMatches)(actionCtx(store), {});
    expect(answer.clusters.find((cluster) => cluster.first === '2023-06-28')).toMatchObject({ eventId: '1', duplicateOf: null, candidates: [] });
  });

  it('never takes a copy from an event it could not read', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Jan A', '6706', 'Wicked Wintah Warmah', '2025-01-18'),
        result('May A', '6706', 'Wicked Wintah Warmah', '2024-05-11'),
        result('May A', '9000', 'Huge Meet', '2024-05-11'),
        result('Other', '9000', 'Huge Meet', '2020-01-01'),
      ],
    });
    const ctx = actionCtx(store);
    const failing = {
      ...ctx,
      runQuery: (ref: unknown, args: unknown) =>
        (args as { eventId?: string }).eventId === '9000' ? Promise.reject(new Error('more than 10000 results of one event')) : ctx.runQuery(ref, args),
    };
    failing.runAction = (ref: unknown, args: unknown) => handlerOf(resultDateOutliers)(failing, args);
    const answer = await handlerOf<Record<string, never>, { clusters: { first: string; duplicateOf: unknown; candidates: unknown[] }[]; unread: unknown[] }>(resultDateMatches)(failing, {});
    expect(answer.clusters.find((cluster) => cluster.first === '2024-05-11')).toMatchObject({
      duplicateOf: null,
      candidates: [{ eventId: '9000', meet: 'Huge Meet', lifters: 1, sameResults: 1, trustedSameResults: 0 }],
    });
    expect(answer.unread).toEqual([{ eventId: '9000', meet: 'Huge Meet', error: 'more than 10000 results of one event' }]);
  });

  it("lists a home meet that itself holds outliers as a candidate without confirming it", async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        ...['A', 'B', 'C'].map((n) => result(`May ${n}`, '1', 'Alpha', '2024-05-11')),
        result('Stray', '1', 'Alpha', '2023-01-01'),
        ...['D', 'E', 'F'].map((n) => result(`Own ${n}`, '2', 'Beta', '2025-01-18')),
        ...['A', 'B'].map((n) => result(`May ${n}`, '2', 'Beta', '2024-05-11')),
      ],
    });
    const answer = await handlerOf<Record<string, never>, { clusters: { eventId: string; first: string; duplicateOf: unknown; candidates: unknown[] }[] }>(resultDateMatches)(actionCtx(store), {});
    expect(answer.clusters.find((cluster) => cluster.eventId === '2' && cluster.first === '2024-05-11')).toMatchObject({
      duplicateOf: null,
      candidates: [{ eventId: '1', meet: 'Alpha', lifters: 2, sameResults: 2, trustedSameResults: 0 }],
    });
  });

  it('lists a cluster it could not match under unread and still matches the rest', async () => {
    const store = fakeMutationCtx({
      lifting_results: [result('Jan A', '6706', 'Wicked Wintah Warmah', '2025-01-18'), result('May A', '6706', 'Wicked Wintah Warmah', '2024-05-11')],
    });
    const ctx = actionCtx(store);
    let calls = 0;
    const failing = {
      ...ctx,
      runQuery: (ref: unknown, args: unknown) => {
        if (getFunctionName(ref as never) === 'resultMatches:rowMatches' && calls++ === 0) return Promise.reject(new Error('more than 200 results of one name within a week'));
        return ctx.runQuery(ref, args);
      },
    };
    failing.runAction = (ref: unknown, args: unknown) => handlerOf(resultDateOutliers)(failing, args);
    const answer = await handlerOf<Record<string, never>, { clusters: { first: string }[]; unread: unknown[] }>(resultDateMatches)(failing, {});
    expect(answer.clusters.map((cluster) => cluster.first)).toEqual(['2025-01-18']);
    expect(answer.unread).toEqual([{ eventId: '6706', meet: 'Wicked Wintah Warmah', error: 'cluster 2024-05-11..2024-05-11: more than 200 results of one name within a week' }]);
  });

  it("marks a cluster anchored only when its event's stored dates are trusted", async () => {
    const store = fakeMutationCtx({
      meets: [{ name: 'Alpha', startDate: '2025-01-18', endDate: '2025-01-18' }],
      lifting_results: [
        ...['A', 'B', 'C'].map((n) => result(`Own ${n}`, '1', 'Alpha', '2025-01-18')),
        result('May A', '1', 'Alpha', '2024-05-11'),
        result('Own D', '2', 'Beta', '2025-01-18'),
        result('May B', '2', 'Beta', '2024-05-11'),
      ],
    });
    const answer = await handlerOf<Record<string, never>, { clusters: { eventId: string; anchored: boolean }[] }>(resultDateMatches)(actionCtx(store), {});
    expect(answer.clusters.map((cluster) => [cluster.eventId, cluster.anchored])).toEqual([
      ['1', true],
      ['2', false],
      ['2', false],
    ]);
  });

  it('counts a copy only with the same division, values, federation and adaptive flag', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Ann', '1', 'Home', '2024-05-11'),
        result('Ann', '2', 'Division', '2024-05-11', { age: "Open Women's 64kg" }),
        result('Ann', '3', 'Values', '2024-05-11', { cjBest: 111 }),
        result('Ann', '4', 'Federation', '2024-05-11', { federation: 'USAMW' }),
        result('Ann', '5', 'Adaptive', '2024-05-11', { adaptive: true }),
        result('Ann', '6', 'Copy', '2024-05-18'),
        result('Ann', '7', 'Too Late', '2024-05-19'),
        result('Ann', '8', 'Impossible', '2024-05-12x'),
        result('Ann', '1', 'Home', '2024-05-12', { total: 300 }),
      ],
    });
    const home = store.docs('lifting_results')[0]!;
    const [matches] = await handlerOf<{ ids: unknown[] }, { eventId: string; sameResult: boolean }[][]>(rowMatches)(store.ctx, { ids: [home._id] });
    expect(matches!.map((m) => [m.eventId, m.sameResult])).toEqual([
      ['2', false],
      ['3', false],
      ['4', false],
      ['5', false],
      ['6', true],
    ]);
  });

  it('counts the same result only when a lift was made, and folds the division\'s case and spaces', async () => {
    const empty = { snatchBest: undefined, cjBest: undefined, total: undefined };
    const bombed = { snatchBest: 0, cjBest: 0, total: 0, snatch1: -60, bodyWeight: 88.4 };
    const store = fakeMutationCtx({
      lifting_results: [
        result('Ann', '1', 'Home', '2024-05-11', empty),
        result('Ann', '2', 'Away', '2024-05-11', empty),
        result('Bo', '1', 'Home', '2024-05-11', bombed),
        result('Bo', '2', 'Away', '2024-05-11', bombed),
        result('Cy', '1', 'Home', '2024-05-11'),
        result('Cy', '2', 'Away', '2024-05-11', { age: "OPEN Men's 89 kg" }),
      ],
    });
    const ids = store.docs('lifting_results').filter((row) => row.eventId === '1').map((row) => row._id);
    const matches = await handlerOf<{ ids: unknown[] }, { eventId: string; sameResult: boolean }[][]>(rowMatches)(store.ctx, { ids });
    expect(matches.map((row) => row.map((m) => [m.eventId, m.sameResult]))).toEqual([[['2', false]], [['2', false]], [['2', true]]]);
  });

  it('refuses more than one batch of results a call', async () => {
    const store = fakeMutationCtx({});
    await expect(handlerOf<{ ids: string[] }, unknown>(rowMatches)(store.ctx, { ids: Array.from({ length: 201 }, (_, i) => `lifting_results:${i}`) })).rejects.toThrow('at most 200');
  });

  it('reads a large cluster 200 results at a time, names at most three candidates, and fails when the outliers cannot be read', async () => {
    const results = Array.from({ length: 250 }, (_, i) => ({ id: `r${i}` }));
    const outliers = { events: [{ eventId: '1', meet: 'Big', meetDates: null, clusters: [{ first: '2024-05-11', last: '2024-05-11', results }] }], unread: [] };
    const copies = ['2', '3', '4', '5'].map((eventId) => ({ id: `m${eventId}`, eventId, meet: `Meet ${eventId}`, date: '2024-05-11', sameResult: true }));
    const runQuery = jest.fn(async (_ref: unknown, { ids }: { ids: string[] }) => ids.map(() => copies));
    const answer = await handlerOf<Record<string, never>, { clusters: { rows: number; candidates: { sameResults: number }[] }[] }>(resultDateMatches)({ runAction: async () => outliers, runQuery }, {});
    expect(runQuery.mock.calls.map(([, args]) => args.ids.length)).toEqual([200, 50]);
    expect(answer.clusters.map(({ rows, candidates }) => [rows, candidates.map(({ sameResults }) => sameResults)])).toEqual([[250, [250, 250, 250]]]);
    const lost = new Error('outliers failed');
    await expect(handlerOf(resultDateMatches)({ runAction: async () => Promise.reject(lost), runQuery }, {})).rejects.toBe(lost);
  });
});
