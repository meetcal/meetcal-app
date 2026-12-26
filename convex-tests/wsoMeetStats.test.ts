import { computeStats, registeredWithWso, statsViewItems, type StatsRow, wsoStats } from '../convex/lib/clubStats';
import { meetKey } from '../convex/lib/viewKeys';
import { jsonChunks, writeView } from '../convex/lib/views';
import { wsoMeetStats } from '../convex/reference';
import { answerPremiumReadsWithoutAPass, ANONYMOUS_AUTH, fakeDb, handlerOf } from './support/fakeDb';

answerPremiumReadsWithoutAPass();

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));

type Row = Record<string, unknown>;

const indexedCtx = (tables: Record<string, Row[]>) => ({ db: fakeDb(tables).db }) as never;

function result(name: string, snatch: number, cj: number, date = '2026-06-20', meet = 'Open'): Row {
  return {
    name,
    nameKey: name.toLowerCase(),
    meet,
    date,
    age: "Open Women's 71kg",
    snatch1: snatch,
    snatch2: 0,
    snatch3: 0,
    cj1: cj,
    cj2: -(cj + 5),
    cj3: 0,
    snatchBest: snatch,
    cjBest: cj,
    total: snatch > 0 && cj > 0 ? snatch + cj : 0,
    federation: 'USAW',
  };
}

function athlete(name: string, club: string, wso: string | undefined, weightClass = '71'): Row {
  return { name, meet: 'Open', club, wso, gender: 'F', weightClass };
}

const ROSTER = [
  athlete('Ann', 'North', 'Carolina'),
  athlete('Bea', 'South', ' carolina '),
  athlete('Cat', 'East', 'Florida'),
  athlete('Dee', 'West', undefined),
  athlete('Eve', 'North', 'Carolina', '77'),
];

const RESULTS = [
  result('Ann', 80, 100),
  result('Bea', 90, 110),
  result('Cat', 95, 120),
  result('Dee', 70, 90),
  result('Ann', 70, 90, '2025-01-01', 'Earlier'),
];

describe("a WSO's meet stats", () => {
  it('match a WSO whatever its case and spacing, and never an entry without one', () => {
    expect(registeredWithWso({ wso: ' carolina ' }, 'Carolina')).toBe(true);
    expect(registeredWithWso({ wso: 'Florida' }, 'Carolina')).toBe(false);
    expect(registeredWithWso({}, 'Carolina')).toBe(false);
  });

  it("count the WSO's registered athletes, and its medals, PRs and make rates as a club's are counted", async () => {
    const ctx = indexedCtx({ athletes: ROSTER, lifting_results: RESULTS });
    const rows = (await computeStats(ctx, 'Open', (entry) => registeredWithWso(entry, 'Carolina'))).rows;
    expect(rows.map((row) => row.name).sort()).toEqual(['Ann', 'Bea']);

    const stats = wsoStats(rows, ROSTER as never, 'Carolina');
    expect(stats.total_athletes).toBe(3);
    expect(stats.athlete_results.map((r) => [r.name, r.total, r.snatch_medal, r.cj_medal, r.total_medal, r.is_pr])).toEqual([
      ['Ann', 180, 'bronze', 'bronze', 'bronze', true],
      ['Bea', 200, 'silver', 'silver', 'silver', false],
    ]);
    expect([stats.gold_medals, stats.silver_medals, stats.bronze_medals]).toEqual([0, 3, 3]);
    expect(stats.total_prs).toBe(1);
    expect(stats.total_weight_lifted).toBe(380);
    expect(stats.snatch_make_rate).toBe(100);
    expect(stats.cj_make_rate).toBe(50);
    expect(stats.combined_make_rate).toBe(67);
  });

  it("leave out another WSO's lifter who shares a name with one of its own", () => {
    const row = (club: string, weightClass: string): StatsRow => ({
      key: 'ann',
      name: 'Ann',
      club,
      weight_class: weightClass,
      body_weight: 70,
      attempts: [80, 0, 0, 100, 0, 0],
      snatch_best: 80,
      cj_best: 100,
      total: 180,
      placings: [1, 1, 1],
      previous_best: null,
    });
    const roster = [athlete('Ann', 'North', 'Carolina'), athlete('Ann', 'Gulf', 'Florida', '64')];
    const stats = wsoStats([row('North', '71'), row('Gulf', '64')], roster as never, 'Florida');
    expect(stats.total_athletes).toBe(1);
    expect(stats.athlete_results).toHaveLength(1);
    expect(stats.gold_medals).toBe(3);
  });

  it('credit a result joined to one of two identical entries to the first entry, as the live path does', () => {
    const row: StatsRow = {
      key: 'ann',
      name: 'Ann',
      club: 'Unattached',
      weight_class: '71',
      body_weight: 70,
      attempts: [80, 0, 0, 100, 0, 0],
      snatch_best: 80,
      cj_best: 100,
      total: 180,
      placings: [1, 1, 1],
      previous_best: null,
    };
    const roster = [athlete('Ann', 'Unattached', 'Carolina'), athlete('Ann', 'Unattached', 'Florida')];
    expect(wsoStats([row], roster as never, 'Carolina').athlete_results).toHaveLength(1);
    const florida = wsoStats([row], roster as never, 'Florida');
    expect(florida.athlete_results).toHaveLength(0);
    expect(florida.total_athletes).toBe(1);
  });

  it("credit each WSO's lifter with their own result when another WSO's lifter has the same name", async () => {
    const entry = (memberId: string, wso: string, club: string, weightClass: string, entryTotal: number) => ({
      name: 'Alex Kim',
      memberId,
      club,
      wso,
      meet: 'Open',
      gender: 'Men',
      weightClass,
      entryTotal,
      age: 30,
      adaptive: false,
    });
    const lifted = (weightClass: string, snatch: number, cj: number) => ({
      ...result('Alex Kim', snatch, cj),
      nameKey: 'alex kim',
      age: `Open Men's ${weightClass}kg`,
    });
    const fake = fakeDb({
      athletes: [entry('1', 'Carolina', 'Club A', '60', 140), entry('2', 'Florida', 'Club B', '94', 290), entry('3', 'Florida', 'Club B', '110', 300)],
      lifting_results: [lifted('60', 65, 85), lifted('94', 130, 170)],
    });
    const query = (wso: string) =>
      handlerOf<{ wso: string; meet: string }, ReturnType<typeof wsoStats>>(wsoMeetStats)({ db: fake.db, auth: ANONYMOUS_AUTH }, { wso, meet: 'Open' });

    const carolina = await query('Carolina');
    expect(carolina.members).toEqual([
      { name: 'Alex Kim', gender: 'Male', weight_class: '60', club: 'Club A', entry_total: 140, snatch_best: 65, cj_best: 85, total: 150 },
    ]);
    expect(carolina.total_weight_lifted).toBe(150);
    expect(carolina.athlete_results.map((r) => r.total)).toEqual([150]);
    expect([carolina.snatch_make_rate, carolina.cj_make_rate]).toEqual([100, 50]);
    expect(carolina.meet_athletes).toBe(3);
    expect(carolina.total_athletes).toBe(1);
    expect(carolina.wso_coverage).toBe('full');

    const florida = await query('Florida');
    expect(florida.members.map((m) => [m.weight_class, m.total])).toEqual([
      ['110', null],
      ['94', 300],
    ]);
    expect(florida.total_weight_lifted).toBe(300);
    expect(florida.total_athletes).toBe(2);
  });

  it('keeps a same-name, same-class unattached pair separate live and in current and legacy stats views', async () => {
    const name = 'Alex Kim';
    const fake = fakeDb({
      athletes: [
        { ...athlete(name, 'Unattached', 'Florida'), entryTotal: 160, memberId: '111111' },
        { ...athlete(name, 'Unattached', 'Georgia'), entryTotal: 180, memberId: '222222' },
      ],
      lifter_names: ['a', 'b'].map((athleteId) => ({ athleteId, nameKey: 'alex kim' })),
      lifter_memberships: [{ membership: '111111', athleteId: 'a' }, { membership: '222222', athleteId: 'b' }],
      lifting_results: [{ ...result(name, 70, 90), lifterId: 'a' }, { ...result(name, 80, 100), lifterId: 'b' }],
    });
    const ctx = { db: fake.db, auth: ANONYMOUS_AUTH } as never;
    const check = async () => {
      for (const [wso, total] of [['Florida', 160], ['Georgia', 180]] as const) {
        const stats = await handlerOf<Row, ReturnType<typeof wsoStats>>(wsoMeetStats)(ctx, { wso, meet: 'Open' });
        expect(stats.athlete_results.map((r) => r.total)).toEqual([total]);
        expect(stats.members.map((r) => r.total)).toEqual([total]);
        expect(JSON.stringify(stats)).not.toMatch(/111111|222222/);
      }
    };
    await check();
    const { rows } = await computeStats(ctx, 'Open');
    for (const stored of [rows, rows.map((row) => ({ ...row, memberId: undefined }))]) {
      await writeView(ctx, meetKey('Open', 'stats'), jsonChunks(statsViewItems(stored, [])), [{ table: 'lifting_results', version: 1 }], { meta: '2026-06-20' });
      await check();
    }
    const mixed = rows.map((row) => ({ ...row, total: 340 }));
    await writeView(ctx, meetKey('Open', 'stats'), jsonChunks([['club_counts', []], ...mixed]), [{ table: 'lifting_results', version: 1 }], { meta: '2026-06-20' });
    await check();
  });

  it("say whether the meet's start list names every entry's WSO, some of them or none", () => {
    const entry = (name: string, wso: string | undefined) => ({ ...athlete(name, 'North', wso), entryTotal: 100 });
    expect(wsoStats([], [entry('Ann', 'Carolina'), entry('Bea', 'Florida')] as never, 'Carolina').wso_coverage).toBe('full');
    expect(wsoStats([], [entry('Ann', 'Carolina'), entry('Bea', ' ')] as never, 'Carolina').wso_coverage).toBe('partial');
    expect(wsoStats([], [entry('Ann', undefined), entry('Bea', '')] as never, 'Carolina').wso_coverage).toBe('none');
    expect(wsoStats([], [], 'Carolina')).toMatchObject({ wso_coverage: 'full', meet_athletes: 0, members: [] });
  });

  it("answer from the meet's stats view when it is fresh", async () => {
    const entry = (name: string, wso: string) => ({ name, club: 'North', wso, meet: 'Open', gender: 'Men', weightClass: '89', entryTotal: 200, memberId: name, age: 40, adaptive: false });
    const viewRow = (name: string): StatsRow => ({
      key: name.toLowerCase(),
      name,
      club: 'North',
      weight_class: '89',
      body_weight: 88,
      attempts: [100, 0, 0, 120, 0, 0],
      snatch_best: 100,
      cj_best: 120,
      total: 220,
      placings: [1, 1, 1],
      previous_best: 200,
    });
    const fake = fakeDb({ athletes: [entry('Al', 'Carolina'), entry('Bo', 'Florida')] });
    await writeView(
      { db: fake.db } as never,
      meetKey('Open', 'stats'),
      jsonChunks(statsViewItems([viewRow('Al'), viewRow('Bo')], [])),
      [{ table: 'lifting_results', version: 1 }],
      { meta: '2026-06-20' },
    );
    const stats = (await handlerOf<{ wso: string; meet: string }, { total_athletes: number; total_prs: number; athlete_results: { name: string }[] }>(wsoMeetStats)(
      { db: fake.db, auth: ANONYMOUS_AUTH },
      { wso: 'Carolina', meet: 'Open' },
    ));
    expect(stats.total_athletes).toBe(1);
    expect(stats.athlete_results.map((r) => r.name)).toEqual(['Al']);
    expect(stats.total_prs).toBe(1);
  });

  it('answer zero athletes for a WSO with nobody at the meet, and refuse an empty WSO or meet', async () => {
    const entry = (name: string, wso: string) => ({ name, club: 'North', wso, meet: 'Open', gender: 'Men', weightClass: '89', entryTotal: 200, memberId: name, age: 40, adaptive: false });
    const fake = fakeDb({ athletes: [entry('Al', 'Carolina'), entry('Bo', 'Carolina')] });
    const query = (args: { wso: string; meet: string }) => handlerOf<typeof args, { total_athletes: number; athlete_results: unknown[] }>(wsoMeetStats)({ db: fake.db, auth: ANONYMOUS_AUTH }, args);
    expect(await query({ wso: 'carolina', meet: 'Open' })).toMatchObject({ total_athletes: 2, athlete_results: [] });
    expect(await query({ wso: 'Florida', meet: 'Open' })).toMatchObject({ total_athletes: 0, athlete_results: [] });
    await expect(query({ wso: ' ', meet: 'Open' })).rejects.toMatchObject({ data: { status: 400 } });
    await expect(query({ wso: 'Carolina', meet: '' })).rejects.toMatchObject({ data: { status: 400 } });
  });
});
