import { timelineMeta } from '../convex/lib/meetData';
import { itemAt } from '../convex/lib/json';
import { normalizeName } from '../convex/lib/names';
import { meetKey } from '../convex/lib/viewKeys';
import { jsonChunks, writeView } from '../convex/lib/views';
import { MEET, result, timelineWorld } from './support/timelineWorld';

const TODAY = '2026-12-20';
const HORIZON = '2023-12-20';

const setToday = (date: string) => jest.setSystemTime(new Date(`${date}T05:00:00Z`));

beforeEach(() => {
  jest.useFakeTimers();
  setToday(TODAY);
});
afterEach(() => jest.useRealTimers());

const ANN_AND_BO = ['Ann Lee', 'Bo Diaz'];

type World = ReturnType<typeof timelineWorld>;

const annAndBo = () =>
  timelineWorld(ANN_AND_BO, [
    result('Ann Lee', '2025-03-01', 180),
    result('Bo Diaz', HORIZON, 200),
    result('Bo Diaz', '2024-01-15', 210),
    result('Bo Diaz', '2024-06-01', 220),
    result('Bo Diaz', '2026-11-01', 230),
  ]);

async function builtInSeveralChunks() {
  const names = Array.from({ length: 32 }, (_, i) => `Lifter ${i}`);
  const dates = Array.from({ length: 1000 }, (_, day) => new Date(Date.UTC(2024, 0, 1 + day)).toISOString().slice(0, 10));
  const world = timelineWorld(names, names.flatMap((name) => dates.map((date, i) => result(name, date, 100 + (i % 200)))));
  await world.build();
  expect((await world.stored()).chunks).toBeGreaterThan(1);
  return world;
}

describe('timelines rebuilt for the entrants whose results changed', () => {
  it.each([
    { later: 'days', today: '2026-12-23', bo: ['2024-01-15', '2024-06-01', '2026-11-01'] },
    { later: 'months', today: '2027-05-20', bo: ['2024-06-01', '2026-11-01'] },
    { later: 'years, past the stored horizon and every stored point', today: '2030-01-02', bo: [] },
  ])('equal a full build $later later, without the points that are now too old', async ({ today, bo }) => {
    const world = annAndBo();
    await world.build();
    setToday(today);
    await world.fake.db.insert('lifting_results', result('Ann Lee', today, 190));
    await world.build(['ann lee']);
    expect(await world.stored()).toEqual(await world.builtInFull());
    expect((await world.pointsOf('bo diaz') as [string][]).map(([date]) => date)).toEqual(bo);
  });

  it('drop old points at every one of many refreshes, so the view never grows past three years', async () => {
    const world = annAndBo();
    await world.build();
    for (let month = 0; month < 48; month += 1) {
      const today = new Date(Date.UTC(2027, month, 11)).toISOString().slice(0, 10);
      setToday(today);
      const name = itemAt(ANN_AND_BO, month % 2);
      await world.fake.db.insert('lifting_results', result(name, today, 150 + month));
      await world.build([normalizeName(name)]);
      expect(await world.stored()).toEqual(await world.builtInFull());
    }
  });

  it('follow a corrected result, a re-dated one, and one moved past the horizon', async () => {
    const world = annAndBo();
    await world.build();
    await world.fake.db.patch(world.resultOf('Ann Lee', '2025-03-01'), { total: 185 });
    await world.build(['ann lee']);
    expect(await world.pointsOf('ann lee')).toEqual([['2025-03-01', 80, 100, 185]]);
    await world.fake.db.patch(world.resultOf('Bo Diaz', '2026-11-01'), { date: '2024-02-02' });
    await world.fake.db.patch(world.resultOf('Bo Diaz', '2024-06-01'), { date: '2020-06-01' });
    await world.build(['bo diaz']);
    expect((await world.pointsOf('bo diaz') as [string][]).map(([date]) => date)).toEqual([HORIZON, '2024-01-15', '2024-02-02']);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('keep an athlete whose last result was deleted, with no points', async () => {
    const world = annAndBo();
    await world.build();
    await world.fake.db.delete(world.resultOf('Ann Lee', '2025-03-01'));
    await world.build(['ann lee']);
    expect(await world.pointsOf('ann lee')).toEqual([]);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('join both spellings of one name on the roster', async () => {
    const world = timelineWorld(['Dee  Park', 'DEE PARK', 'Bo Diaz'], [result('Dee Park', '2025-06-01', 110)]);
    await world.build();
    await world.fake.db.insert('lifting_results', result('dee  PARK', '2025-07-01', 116));
    await world.build(['dee park']);
    expect(await world.pointsOf('names')).toEqual(['Bo Diaz', 'DEE PARK', 'Dee  Park']);
    expect((await world.pointsOf('dee park') as [string][]).map(([date]) => date)).toEqual(['2025-06-01', '2025-07-01']);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('find a name whose key would change if it were normalized twice', async () => {
    const name = '\u0399\u0308\u0301\u03c1\u03b9\u03c2 Lee';
    expect(normalizeName(normalizeName(name))).not.toBe(normalizeName(name));
    const world = timelineWorld([name], [result(name, '2025-06-01', 110)]);
    await world.build();
    await world.fake.db.insert('lifting_results', result(name, '2025-07-01', 116));
    await world.build([normalizeName(name)]);
    expect(await world.pointsOf(normalizeName(name))).toHaveLength(2);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('leave out the hidden federations', async () => {
    const world = annAndBo();
    await world.build();
    await world.fake.db.insert('lifting_results', result('Ann Lee', '2026-02-01', 400, { federation: 'BWL' }));
    await world.fake.db.insert('lifting_results', result('Ann Lee', '2026-03-01', 402, { federation: 'WCH' }));
    await world.fake.db.insert('lifting_results', result('Ann Lee', '2026-04-01', 190, { federation: undefined }));
    await world.build(['ann lee']);
    expect(await world.pointsOf('ann lee')).toEqual([['2025-03-01', 80, 100, 180], ['2026-04-01', 85, 105, 190]]);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('equal a full build of a view stored in several chunks', async () => {
    const world = await builtInSeveralChunks();
    await world.fake.db.insert('lifting_results', result('Lifter 12', TODAY, 301));
    await world.build(['lifter 12']);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('read the results of the changed athletes alone, and not the roster', async () => {
    const names = Array.from({ length: 40 }, (_, i) => `Lifter ${i}`);
    const world = timelineWorld(names, names.flatMap((name) => Array.from({ length: 12 }, (_, month) => result(name, `2025-${String(month + 1).padStart(2, '0')}-01`, 100 + month))));
    await world.build();
    world.fake.reads.count = 0;
    await world.build(['lifter 7']);
    const changedResults = 12;
    const versionsHeadersAndChunks = 6;
    expect(world.fake.reads.count).toBeLessThanOrEqual(changedResults + versionsHeadersAndChunks);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });
});

describe('timelines are built from the whole roster when the stored view cannot be updated', () => {
  const storeView = (world: World, items: readonly unknown[], horizon?: string) =>
    writeView(world.ctx, meetKey(MEET, 'timelines'), jsonChunks(items), [], { meta: horizon && timelineMeta(horizon) });

  const staleBo: unknown[] = [['names', ANN_AND_BO], ['ann lee', []], ['bo diaz', []]];

  it.each([
    { what: 'there is none', store: async () => {} },
    { what: 'it predates lifter-aware bests', store: (world: World) => writeView(world.ctx, meetKey(MEET, 'timelines'), jsonChunks(staleBo), [], { meta: HORIZON }) },
    { what: 'it has no horizon', store: (world: World) => storeView(world, staleBo) },
    { what: 'its horizon is later than today’s', store: (world: World) => storeView(world, staleBo, '2023-12-21') },
    { what: 'one of several changed athletes is not in it', changed: ['ann lee', 'bo diaz'], store: (world: World) => storeView(world, [['names', ['Bo Diaz']], ['bo diaz', []]], HORIZON) },
    { what: 'an athlete who did not change is missing from its timelines', store: (world: World) => storeView(world, [['names', ANN_AND_BO], ['ann lee', []]], HORIZON) },
    { what: 'it holds a timeline of an athlete it does not name', store: (world: World) => storeView(world, [['names', ['Ann Lee']], ['ann lee', []], ['bo diaz', []]], HORIZON) },
    { what: 'it holds one timeline twice and lacks another', store: (world: World) => storeView(world, [['names', ANN_AND_BO], ['ann lee', []], ['ann lee', []]], HORIZON) },
    { what: 'a changed athlete is in neither its names nor its timelines', store: (world: World) => storeView(world, [['names', ['Bo Diaz']], ['bo diaz', []]], HORIZON) },
    { what: 'a changed athlete is missing from its timelines', store: (world: World) => storeView(world, [['names', ANN_AND_BO], ['bo diaz', []]], HORIZON) },
    { what: 'a changed athlete is missing from its names', store: (world: World) => storeView(world, [['names', ['Bo Diaz']], ['ann lee', []], ['bo diaz', []]], HORIZON) },
  ])('because $what', async ({ store, changed = ['ann lee'] }: { store: (world: World) => Promise<unknown>; changed?: string[] }) => {
    const world = annAndBo();
    await store(world);
    await world.build(changed);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it.each([
    { what: 'another shape', chunks: jsonChunks([{ broken: 1 }]) },
    { what: 'a point of another shape', chunks: jsonChunks([['names', ANN_AND_BO], ['ann lee', []], ['bo diaz', [['2025-01-01', '1', 2, 3]]]]) },
    { what: 'nothing', chunks: ['[]'] },
    { what: 'broken JSON', chunks: ['[["names",["Ann'] },
  ])('because it holds $what, which it says in the log', async ({ chunks }) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const world = annAndBo();
    await writeView(world.ctx, meetKey(MEET, 'timelines'), chunks, [], { meta: timelineMeta(HORIZON) });
    await world.build(['ann lee']);
    expect(await world.stored()).toEqual(await world.builtInFull());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`stored timelines of ${MEET}`), expect.any(Error));
    warn.mockRestore();
  });

  it('because one of its chunks is gone', async () => {
    const world = await builtInSeveralChunks();
    const lost = world.fake.docs('view_chunks').find((chunk) => chunk.key === meetKey(MEET, 'timelines') && chunk.index === 1);
    await world.fake.db.delete(lost?._id ?? '');
    await world.fake.db.insert('lifting_results', result('Lifter 12', TODAY, 301));
    await world.build(['lifter 12']);
    expect(await world.stored()).toEqual(await world.builtInFull());
  });

  it('without first reading the changed athletes', async () => {
    const world = annAndBo();
    await storeView(world, [['names', ['Bo Diaz']], ['bo diaz', []]], HORIZON);
    const queries = jest.spyOn(world.fake.db, 'query');
    await world.build(['ann lee', 'bo diaz']);
    expect(queries.mock.calls.filter(([table]) => table === 'lifting_results')).toHaveLength(2);
  });
});
