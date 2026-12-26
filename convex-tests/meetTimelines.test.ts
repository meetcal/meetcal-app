import { upsertLiftingResults, deleteLiftingResults } from '../convex/ingest';
import { HISTORY_READY, writeHistories } from '../convex/lib/history';
import { itemAt } from '../convex/lib/json';
import { computeTimelines, timelinesFromResults } from '../convex/lib/meetData';
import { INDEX_RANGES_ONE_QUERY_MAY_READ } from '../convex/lib/readBudget';
import { toApiLiftingResult } from '../convex/lib/results';
import { normalizeName } from '../convex/lib/names';
import { meetKey } from '../convex/lib/viewKeys';
import { readViewJsonAnyAge } from '../convex/lib/views';
import { live } from '../convex/parity';
import { packageForMeet } from '../convex/meets';
import { buildMeetTimelines } from '../convex/views';
import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from './support/fakeDb';

type Row = Record<string, unknown>;

answerPremiumReadsWithoutAPass();

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));

const HORIZON = '2024-01-01';
const READY = { data_versions: [{ table: HISTORY_READY, version: 1 }] };

const result = (name: string, date: string, values: Row = {}): Row => ({
  eventId: `event ${date}`,
  meet: `Meet of ${date}`,
  name,
  nameKey: normalizeName(name),
  date,
  federation: 'USAW',
  adaptive: false,
  ...values,
});

const entrant = (name: string, meet = 'Open'): Row => ({ name, meet, memberId: name, age: 30, club: 'Club', gender: 'Women', weightClass: '64kg', entryTotal: 1, adaptive: false });

async function storeWith(results: readonly Row[], tables: Record<string, Row[]> = {}) {
  const store = fakeMutationCtx({ ...READY, ...tables, lifting_results: [...results] });
  await writeHistories(store.ctx as never, results.map((row) => String(row.nameKey)));
  const queried: string[] = [];
  const { query } = store.db;
  store.ctx.db.query = (table) => {
    queried.push(table);
    return query(table);
  };
  store.reads.count = 0;
  return { ...store, queried };
}

const CAREERS: { what: string; names: string[]; results: Row[]; timelines: unknown }[] = [
  {
    what: 'keep results from the horizon on, oldest first, and drop earlier and undated ones',
    names: ['Ann Lee'],
    results: [
      result('Ann Lee', '2026-03-01', { snatchBest: 90, cjBest: 110, total: 200 }),
      result('Ann Lee', '1970-01-01', { snatchBest: 150, cjBest: 180, total: 330 }),
      result('Ann Lee', '2023-12-31', { snatchBest: 99, cjBest: 121, total: 220 }),
      result('Ann Lee', '2024-01-01', { snatchBest: 80, cjBest: 100, total: 180 }),
    ],
    timelines: [['ann lee', [['2024-01-01', 80, 100, 180], ['2026-03-01', 90, 110, 200]]]],
  },
  {
    what: 'read a bombed lift, a missed attempt and a missing total as zero, and an attempt over the stored best as the best',
    names: ['Bo Kim'],
    results: [
      result('Bo Kim', '2025-01-01', { snatch1: -80, snatch2: -80, snatch3: -80, snatchBest: 0, cj1: 100, cj2: 105, cj3: -110, cjBest: 105, total: 0 }),
      result('Bo Kim', '2025-02-01', { snatch1: 80, snatch2: 84, snatchBest: 80, cj1: -100 }),
      result('Bo Kim', '2025-03-01'),
    ],
    timelines: [['bo kim', [['2025-01-01', 0, 105, 0], ['2025-02-01', 84, 0, 0], ['2025-03-01', 0, 0, 0]]]],
  },
  {
    what: 'keep every result of one date in the order stored',
    names: ['Cy Diaz'],
    results: [
      result('Cy Diaz', '2025-05-05', { snatchBest: 70, cjBest: 90, total: 160, meet: 'Morning' }),
      result('Cy Diaz', '2025-05-05', { snatchBest: 60, cjBest: 95, total: 155, meet: 'Evening' }),
      result('Cy Diaz', '2025-05-05', { snatchBest: 65, cjBest: 85, total: 150, meet: 'Night' }),
    ],
    timelines: [['cy diaz', [['2025-05-05', 70, 90, 160], ['2025-05-05', 60, 95, 155], ['2025-05-05', 65, 85, 150]]]],
  },
  {
    what: 'join two spellings of one name, on the roster and in the results',
    names: ['Dee  Park', 'DEE PARK'],
    results: [result('Dee Park', '2025-06-01', { snatchBest: 50, cjBest: 60, total: 110 }), result('dee  PARK', '2025-07-01', { snatchBest: 52, cjBest: 63, total: 115 })],
    timelines: [['dee park', [['2025-06-01', 50, 60, 110], ['2025-07-01', 52, 63, 115]]]],
  },
  {
    what: 'leave out the hidden federations and keep a result that names none',
    names: ['Eli Fox', 'Flo Hill'],
    results: [
      result('Eli Fox', '2025-01-01', { federation: 'BWL', snatchBest: 200, cjBest: 200, total: 400 }),
      result('Eli Fox', '2025-02-01', { federation: 'WCH', snatchBest: 201, cjBest: 201, total: 402 }),
      result('Eli Fox', '2025-03-01', { federation: undefined, snatchBest: 100, cjBest: 120, total: 220 }),
      result('Eli Fox', '2025-04-01', { federation: 'USAMW', snatchBest: 101, cjBest: 121, total: 222 }),
      result('Flo Hill', '2025-01-01', { federation: 'WCH', snatchBest: 70, cjBest: 90, total: 160 }),
    ],
    timelines: [
      ['eli fox', [['2025-03-01', 100, 120, 220], ['2025-04-01', 101, 121, 222]]],
      ['flo hill', []],
    ],
  },
  {
    what: 'never credit a shared name with the best lifts of two people, including one before the horizon',
    names: ['Ann Lee'],
    results: [
      result('Ann Lee', '2023-01-01', { lifterId: 'a', snatchBest: 90, cjBest: 100, total: 190 }),
      result('Ann Lee', '2025-02-01', { lifterId: 'b', snatchBest: 85, cjBest: 115, total: 200 }),
    ],
    timelines: [['ann lee', []]],
  },
  {
    what: 'list an athlete with no results with none',
    names: ['Zed New', 'Ann Lee'],
    results: [result('Ann Lee', '2025-01-01', { snatchBest: 80, cjBest: 100, total: 180 })],
    timelines: [
      ['ann lee', [['2025-01-01', 80, 100, 180]]],
      ['zed new', []],
    ],
  },
];

describe("a meet's year-best timelines", () => {
  it.each(CAREERS)('$what', async ({ names, results, timelines }) => {
    const { ctx } = await storeWith(results);
    expect(await computeTimelines(ctx as never, names, HORIZON)).toEqual(timelines);
    expect(await timelinesFromResults(ctx as never, names, HORIZON)).toEqual(timelines);
  });

  it('hold the whole of a long career', async () => {
    const dates = Array.from({ length: 600 }, (_, day) => new Date(Date.UTC(2024, 0, 1 + day)).toISOString().slice(0, 10));
    const { ctx } = await storeWith(dates.map((date, i) => result('Gil Long', date, { snatchBest: 1 + i, cjBest: 2 + i, total: 3 + 2 * i })));
    const [, points] = itemAt(await computeTimelines(ctx as never, ['Gil Long'], HORIZON), 0);
    expect(points).toHaveLength(600);
    expect(points[0]).toEqual(['2024-01-01', 1, 2, 3]);
    expect(points[599]).toEqual(['2025-08-22', 600, 601, 1201]);
  });

  it('read one summary per athlete and none of their results', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `Athlete ${i}`);
    const results = names.flatMap((name) => Array.from({ length: 12 }, (_, month) => result(name, `2025-${String(month + 1).padStart(2, '0')}-01`, { total: 100 + month })));
    const { ctx, reads, queried } = await storeWith(results);
    await computeTimelines(ctx as never, names, HORIZON);
    expect(reads.count).toBe(1 + names.length);
    expect(queried).not.toContain('lifting_results');
  });

  it('reads one history per name for a large legacy roster and keeps namesakes out of its bests', async () => {
    const names = Array.from({ length: 2050 }, (_, index) => `Athlete ${index}`);
    const entries = names.map((name, index) => {
      const nameKey = normalizeName(name);
      const latest = toApiLiftingResult(result(name, '2026-03-01', { lifterId: 'a', total: 170 }) as never);
      const earlier = { ...latest, date: '2026-01-01', lifter_id: index === 0 ? 'b' : 'a', total: 200 };
      return {
        history: { nameKey, json: JSON.stringify([latest, earlier]) },
        summary: { nameKey, latest: JSON.stringify([latest]), marks: JSON.stringify([[latest.date, 0, 0, 170], [earlier.date, 0, 0, 200]]) },
      };
    });
    const { ctx, queried } = await storeWith([], {
      athlete_summary: entries.map((row) => row.summary),
      athlete_history: entries.map((row) => row.history),
    });
    const timelines = await computeTimelines(ctx as never, names, HORIZON);
    expect(queried).toHaveLength(names.length + 1);
    expect(queried.length).toBeLessThan(INDEX_RANGES_ONE_QUERY_MAY_READ);
    expect(timelines).toHaveLength(names.length);
    expect(new Map(timelines).get('athlete 0')).toEqual([]);
    expect(new Map(timelines).get('athlete 1')?.map((point) => point[3])).toEqual([200, 170]);
  });

  it('declines a live roster too large for a single query before reading individual histories', async () => {
    const names = Array.from({ length: INDEX_RANGES_ONE_QUERY_MAY_READ }, (_, index) => `Athlete ${index}`);
    const { ctx, queried } = await storeWith([]);
    await expect(computeTimelines(ctx as never, names, HORIZON)).rejects.toThrow(/refreshed year bests/);
    expect(queried).toHaveLength(0);
  });

  it('spend at most two index ranges in computeTimelines on an athlete with no results', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `Newcomer ${i}`);
    const { ctx, queried } = await storeWith([]);
    await computeTimelines(ctx as never, names, HORIZON);
    expect(queried.length).toBeLessThanOrEqual(1 + 2 * names.length);
  });

  it('follow a result as it is added, corrected and deleted', async () => {
    const { ctx } = await storeWith([], { athletes: [entrant('Ann Lee')] });
    const stored = { eventId: '7', meet: 'Spring', date: new Date().toISOString().slice(0, 10), name: 'Ann Lee', age: "Open Women's 64 kg", federation: 'USAW', adaptive: false, snatchBest: 80, cjBest: 100, total: 180 };
    const built = async () => {
      await handlerOf(buildMeetTimelines)(ctx, { meet: 'Open' });
      return JSON.parse((await readViewJsonAnyAge(ctx as never, meetKey('Open', 'timelines'))) ?? 'null') as unknown;
    };
    await handlerOf(upsertLiftingResults)(ctx, { rows: [stored] });
    expect(await built()).toEqual([['names', ['Ann Lee']], ['ann lee', [[stored.date, 80, 100, 180]]]]);
    await handlerOf(upsertLiftingResults)(ctx, { rows: [{ ...stored, snatchBest: 82, total: 182 }] });
    expect(await built()).toEqual([['names', ['Ann Lee']], ['ann lee', [[stored.date, 82, 100, 182]]]]);
    await handlerOf(deleteLiftingResults)(ctx, { keys: [{ eventId: '7', meet: 'Spring', name: 'Ann Lee', age: "Open Women's 64 kg" }] });
    expect(await built()).toEqual([['names', ['Ann Lee']], ['ann lee', []]]);
  });
});

describe('the parity check of a meet package', () => {
  it('computes the year bests from the results, so it finds a summary that an edit outside ingest left behind', async () => {
    const meet = { name: 'Open', status: 'completed', startDate: '2025-06-01', endDate: '2025-06-01', timeZone: 'America/New_York', venueName: 'V', venueStreet: 'S', venueCity: 'C', venueState: 'OH', venueZip: '1', updatedAt: 1 };
    const { ctx, docs } = await storeWith([result('Ann Lee', '2025-03-01', { snatchBest: 80, cjBest: 100, total: 180 })], { meets: [meet], athletes: [entrant('Ann Lee')] });
    await ctx.db.patch(itemAt(docs('lifting_results'), 0)._id, { total: 190 });
    const args = { meet: 'Open', historyCutoffDate: '2024-01-01' };
    const bestTotal = (json: string) => (JSON.parse(json) as { year_bests: { best_total: number }[] }).year_bests.map((bests) => bests.best_total);
    expect(bestTotal((await handlerOf<Row, { json: string }>(packageForMeet)(ctx, args)).json)).toEqual([180]);
    expect(bestTotal(await handlerOf<Row, string>(live)(ctx, { endpoint: 'package', args }))).toEqual([190]);
  });
});
