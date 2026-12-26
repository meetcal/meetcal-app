import { computeStats, type StatsRow, clubStats, wsoStats } from '../convex/lib/clubStats';
import { liftKey, medalFor, medalGroupOf, rankOf } from '../convex/lib/medals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatResults } from '../convex/scrapers/parse/sport80';
import { clubKey } from '../convex/lib/clubs';
import { itemAt } from '../convex/lib/json';
import { fakeDb } from './support/fakeDb';

type Row = Record<string, unknown>;

const fakeCtx = (tables: Record<string, Row[]>) => ({ db: fakeDb(tables).db }) as never;

function result(name: string, snatch: number, cj: number): Row {
  return {
    name,
    nameKey: name.toLowerCase(),
    meet: 'Open',
    date: '2026-06-20',
    age: 'Open Women',
    snatchBest: snatch,
    cjBest: cj,
    total: snatch > 0 && cj > 0 ? snatch + cj : 0,
    federation: 'USAW',
  };
}

function athlete(name: string, club: string, weightClass = '71'): Row {
  return { name, meet: 'Open', club, gender: 'F', weightClass };
}

describe('club meet stats placings', () => {
  it('give a bombed-out lift or total no placing and no medal', async () => {
    const ctx = fakeCtx({
      athletes: [athlete('Ann', 'North', '58'), athlete('Bea', 'North'), athlete('Cat', 'South')],
      lifting_results: [
        result('Ann', 80, 0),
        result('Bea', 0, 110),
        result('Cat', 90, 100),
      ],
    });
    const rows = (await computeStats(ctx, 'Open')).rows;
    const placings = Object.fromEntries(rows.map((row) => [row.name, row.placings]));
    expect(placings).toEqual({
      Ann: [1, null, null],
      Bea: [null, 1, null],
      Cat: [1, 2, 1],
    });

    const north = clubStats(rows, 'North', 2);
    expect([north.gold_medals, north.silver_medals, north.bronze_medals]).toEqual([2, 0, 0]);
    const attempts = rows.filter((row) => row.club === 'North').map((row) => row.attempts);
    const taken = (lifts: number[][]) => lifts.flat().filter((attempt) => attempt !== 0).length;
    expect([north.snatch_attempts, north.cj_attempts]).toEqual([taken(attempts.map((six) => six.slice(0, 3))), taken(attempts.map((six) => six.slice(3)))]);
    expect(clubStats(rows, 'Nobody Lifted', 1)).toMatchObject({ snatch_attempts: 0, cj_attempts: 0 });
    expect(north.athlete_results.map((r) => [r.name, r.snatch_medal, r.cj_medal, r.total_medal, r.medal])).toEqual([
      ['Ann', 'gold', null, null, null],
      ['Bea', null, 'gold', null, null],
    ]);
  });

  it('award no medal for a zero lift a stale stats view still placed', () => {
    const stale: StatsRow = {
      key: 'ann',
      name: 'Ann',
      club: 'North',
      weight_class: '58',
      body_weight: 57,
      attempts: [-80, -80, -80, 100, 105, 110],
      snatch_best: 0,
      cj_best: 110,
      total: 0,
      placings: [1, 1, 1],
      previous_best: null,
    };
    const stats = clubStats([stale], 'North', 1);
    expect([stats.gold_medals, stats.silver_medals, stats.bronze_medals]).toEqual([1, 0, 0]);
    expect(stats.athlete_results[0]).toMatchObject({ snatch_medal: null, cj_medal: 'gold', total_medal: null, medal: null });
  });

  it('rank results equal on every field together and leave non-positive values unplaced', () => {
    const key = (lift: number): readonly [number, number, number, number] => [lift, lift, 1, 80];
    expect(rankOf(key(90), [key(100), key(100), key(90)])).toBe(3);
    expect(rankOf(key(-5), [key(10)])).toBeNull();
    expect(medalFor(3)).toBe('bronze');
    expect(medalFor(4)).toBeNull();
    expect(medalFor(null)).toBeNull();
  });
});

function lifted(name: string, age: string | undefined, snatches: number[], cjs: number[], bodyWeight?: number): Row {
  const best = (attempts: number[]) => Math.max(0, ...attempts);
  const snatchBest = best(snatches);
  const cjBest = best(cjs);
  return {
    name,
    nameKey: name.toLowerCase(),
    meet: 'Open',
    date: '2026-06-20',
    age,
    bodyWeight,
    snatch1: snatches[0],
    snatch2: snatches[1],
    snatch3: snatches[2],
    snatchBest,
    cj1: cjs[0],
    cj2: cjs[1],
    cj3: cjs[2],
    cjBest,
    total: snatchBest > 0 && cjBest > 0 ? snatchBest + cjBest : 0,
    federation: 'USAW',
  };
}

const W71 = "Open Women's 71kg";

async function placingsOf(tables: Record<string, Row[]>): Promise<Record<string, StatsRow['placings']>> {
  const rows = (await computeStats(fakeCtx(tables), 'Open')).rows;
  return Object.fromEntries(rows.map((row) => [row.name, row.placings]));
}

describe('club meet stats tie-breaks', () => {
  it('place a tied total by the lighter clean & jerk that made it, as it was lifted first', async () => {
    const placings = await placingsOf({
      athletes: [athlete('Ann', 'North'), athlete('Bea', 'South')],
      lifting_results: [
        lifted('Ann', W71, [95, 100, -103], [120, 124, 127], 70),
        lifted('Bea', W71, [90, 97, -100], [130, -135, -135], 69),
      ],
    });
    expect(placings).toEqual({ Ann: [1, 2, 1], Bea: [2, 1, 2] });
  });

  it('place the same weight by the lower attempt number, and share it on the same attempt', async () => {
    const placings = await placingsOf({
      athletes: [athlete('Ann', 'North'), athlete('Bea', 'South'), athlete('Cat', 'South')],
      lifting_results: [
        lifted('Ann', W71, [-98, 98, -102], [129, -133, -134], 70.5),
        lifted('Bea', W71, [94, 98, -101], [124, 129, -133], 70.9),
        lifted('Cat', W71, [94, 98, -101], [124, 129, -133], 70.1),
      ],
    });
    expect(placings).toEqual({ Ann: [1, 1, 1], Bea: [1, 2, 2], Cat: [1, 2, 2] });
  });

  it('give every lifter sharing gold a gold medal, and the next lifter bronze', async () => {
    const rows = (await computeStats(
      fakeCtx({
        athletes: [athlete('Ann', 'North'), athlete('Bea', 'South'), athlete('Cat', 'South')],
        lifting_results: [
          lifted('Ann', W71, [80, -85, -85], [100, -105, -105], 70.8),
          lifted('Bea', W71, [80, -85, -85], [100, -105, -105], 68.2),
          lifted('Cat', W71, [75, -80, -80], [95, -100, -100], 69),
        ],
      }),
      'Open',
    )).rows;
    expect(Object.fromEntries(rows.map((row) => [row.name, row.placings]))).toEqual({
      Ann: [1, 1, 1],
      Bea: [1, 1, 1],
      Cat: [3, 3, 3],
    });
    expect(clubStats(rows, 'North', 1)).toMatchObject({ gold_medals: 3, silver_medals: 0, bronze_medals: 0 });
    expect(clubStats(rows, 'South', 2)).toMatchObject({ gold_medals: 3, silver_medals: 0, bronze_medals: 3 });
  });

  it('count a missing attempt, or before 2017 a missing body weight, last', () => {
    const date = '2026-06-20';
    const known = liftKey({ date, snatchBest: 80, snatch1: 80, bodyWeight: 70 }, 'snatch');
    const unknown = liftKey({ date, snatchBest: 80, bodyWeight: 0 }, 'snatch');
    expect(known).toEqual([80, 80, 1]);
    expect(unknown).toEqual([80, 80, 4]);
    expect(rankOf(unknown, [known, unknown])).toBe(2);
    expect(liftKey({ date, cjBest: 120, cj1: -120, cj2: 120, total: 200 }, 'total')).toEqual([200, 120, 2]);

    const before = '2016-06-20';
    const weighed = liftKey({ date: before, snatchBest: 80, snatch1: 80, bodyWeight: 70 }, 'snatch');
    const unweighed = liftKey({ date: before, snatchBest: 80, snatch1: 80, bodyWeight: 0 }, 'snatch');
    expect(weighed).toEqual([80, 70, 80, 1]);
    expect(unweighed).toEqual([80, Infinity, 80, 1]);
    expect(rankOf(unweighed, [weighed, unweighed])).toBe(2);
  });

  it('break a tie by the lighter body weight first before 2017', () => {
    const ann = { snatchBest: 85, cjBest: 115, cj1: 115, total: 200, bodyWeight: 68 };
    const bea = { snatchBest: 82, cjBest: 118, cj1: 118, total: 200, bodyWeight: 66.5 };
    const placings = (date: string) => {
      const keys = [liftKey({ ...ann, date }, 'total'), liftKey({ ...bea, date }, 'total')];
      return keys.map((key) => rankOf(key, keys));
    };
    expect(placings('2015-06-20')).toEqual([2, 1]);
    expect(placings('2016-12-31')).toEqual([2, 1]);
    expect(placings('2017-01-01')).toEqual([1, 2]);
  });
});

describe('club meet stats ranking groups', () => {
  it('rank a finisher missing from the roster without giving them a row', async () => {
    const rows = (await computeStats(
      fakeCtx({
        athletes: [athlete('Ann', 'North'), athlete('Bea', 'North')],
        lifting_results: [
          lifted('Ann', W71, [80, 85, 88], [100, 105, 110], 70),
          lifted('Bea', W71, [70, 75, -78], [90, 95, -98], 70),
          lifted('Dee Late', W71, [90, 93, 95], [115, 118, 120], 70),
          lifted('Eve Gone', W71, [-60, -60, -60], [130, -135, -135], 70),
        ],
      }),
      'Open',
    )).rows;
    expect(Object.fromEntries(rows.map((row) => [row.name, row.placings]))).toEqual({ Ann: [2, 3, 2], Bea: [3, 4, 3] });
    const north = clubStats(rows, 'North', 2);
    expect([north.gold_medals, north.silver_medals, north.bronze_medals]).toEqual([0, 2, 3]);
  });

  it("group by the result's division, not the roster's weight class", async () => {
    const placings = await placingsOf({
      athletes: [athlete('Ann', 'North', '71'), athlete('Bea', 'South', '64'), athlete('Cat', 'South', '71')],
      lifting_results: [
        lifted('Ann', W71, [80, -85, -85], [100, -105, -105], 70),
        lifted('Bea', W71, [85, -90, -90], [105, -110, -110], 66),
        lifted('Cat', "Junior Women's 71kg", [60, -65, -65], [80, -85, -85], 70),
      ],
    });
    expect(placings).toEqual({ Ann: [2, 2, 2], Bea: [1, 1, 1], Cat: [1, 1, 1] });
  });

  it('rank a name once per division, by its best result there', async () => {
    const placings = await placingsOf({
      athletes: [athlete('Ann', 'North'), athlete('Bea', 'South')],
      lifting_results: [
        lifted('Ann', W71, [80, -85, -85], [100, -105, -105], 70),
        lifted('Bea', W71, [85, -90, -90], [105, -110, -110], 70),
        lifted('Bea', W71, [90, -95, -95], [-110, -110, -110], 70),
      ],
    });
    expect(placings).toEqual({ Ann: [2, 2, 2], Bea: [1, 1, 1] });
  });

  it('place an athlete lifting in two divisions in each, and report the better total', async () => {
    const placings = await placingsOf({
      athletes: [athlete('Ann', 'North'), athlete('Bea', 'South'), athlete('Cat', 'South')],
      lifting_results: [
        lifted('Ann', W71, [82, -85, -85], [102, -105, -105], 70),
        lifted('Ann', "Junior Women's 71kg", [80, -85, -85], [100, -105, -105], 70),
        lifted('Bea', W71, [85, -90, -90], [105, -110, -110], 70),
        lifted('Cat', "Junior Women's 71kg", [79, -85, -85], [99, -105, -105], 70),
      ],
    });
    expect(placings).toEqual({ Ann: [2, 2, 2], Bea: [1, 1, 1], Cat: [2, 2, 2] });
  });

  it('fall back to the roster gender and weight class for a division with no class', () => {
    expect(medalGroupOf("Open Men's 110+kg", undefined)).toBe("open men's 110+kg");
    expect(medalGroupOf("Women's Masters (35-39) 86 kg", undefined)).toBe("women's masters (35-39) 86 kg");
    expect(medalGroupOf('Open Women', { gender: 'F', weightClass: '58' })).toBe('Women\u000058\u0000open women');
    expect(medalGroupOf(undefined, { gender: 'F', weightClass: '58' })).toBe('Women\u000058\u0000');
    expect(medalGroupOf('Open Women', undefined)).toBeNull();
    expect(medalGroupOf(undefined, undefined)).toBeNull();
  });
});

describe('club meet stats from Sport80 rows', () => {
  const DMV_95: { data: Record<string, unknown>[] } = JSON.parse(
    readFileSync(join(__dirname, 'scrapers/fixtures/sport80-results-7507-95kg.json'), 'utf8'),
  );

  it('rank by division and attempts, as the table carries no placing', async () => {
    const results = formatResults('USAW', '7507', 'Open', Date.UTC(2026, 8, 20), DMV_95.data).map((row) => {
      return { ...row, age: row.age ?? undefined, bodyWeight: row.bodyWeight ?? undefined };
    });
    const rows = (await computeStats(
      fakeCtx({
        athletes: [
          athlete('Grant Miller', 'North', '95'),
          athlete('Alfred Westley', 'North', '95'),
          athlete('Ashvin Pidaparti', 'South', '95'),
          athlete('Keith Wright', 'South', '95'),
        ],
        lifting_results: results,
      }),
      'Open',
    )).rows;
    expect(Object.fromEntries(rows.map((row) => [row.name, row.placings]))).toEqual({
      'Grant Miller': [2, 2, 2],
      'Alfred Westley': [3, 3, 3],
      'Ashvin Pidaparti': [3, 4, 4],
      'Keith Wright': [2, 2, 2],
    });
    expect(clubStats(rows, 'North', 2)).toMatchObject({ gold_medals: 0, silver_medals: 3, bronze_medals: 3 });
    expect(clubStats(rows, 'South', 2)).toMatchObject({ gold_medals: 0, silver_medals: 3, bronze_medals: 1 });
  });
});

describe('club meet stats for two lifters of one name (#247)', () => {
  const lifter = (club: string, weightClass: string, age: string, snatch: number, cj: number): [Row, Row] => [
    { name: 'John Smith', meet: 'Open', club, gender: 'M', weightClass },
    { ...result('John Smith', snatch, cj), age },
  ];

  it("credits each lifter's result to their own club, matched on the class their division names", async () => {
    const [x, xResult] = lifter('Club X', '61', "Open Men's 61kg", 110, 140);
    const [y, yResult] = lifter('Club Y', '89', "Open Men's 89kg", 130, 170);
    const ctx = fakeCtx({ athletes: [x, y], lifting_results: [xResult, yResult] });
    const rows = (await computeStats(ctx, 'Open')).rows;
    expect(rows.map((r) => [r.club, r.weight_class, r.total]).sort()).toEqual([
      ['Club X', '61', 250],
      ['Club Y', '89', 300],
    ]);
    expect(clubStats(rows, 'Club X', 1).athlete_results.map((r) => [r.weight_class, r.total, r.total_medal])).toEqual([['61', 250, 'gold']]);
    expect(clubStats(rows, 'Club Y', 1).athlete_results.map((r) => [r.weight_class, r.total, r.total_medal])).toEqual([['89', 300, 'gold']]);
  });

  it('keeps one result out of both clubs when neither identity nor class settles the owner', async () => {
    const [first, performance] = lifter('Club X', '89', "Open Men's 89kg", 110, 140);
    const [second] = lifter('Club Y', '89', "Open Men's 89kg", 130, 170);
    const ctx = fakeCtx({ athletes: [first, second], lifting_results: [performance] });
    expect((await computeStats(ctx, 'Open')).rows).toEqual([]);
  });

  it('takes the class match when its club is spelled two ways (one club)', async () => {
    const [x] = lifter('Club X', '61', "Open Men's 61kg", 0, 0);
    const [y, yResult] = lifter('ONG Weightlifting', '89', "Open Men's 89kg", 130, 170);
    const yAgain = { ...y, club: 'Ong  Weightlifting' };
    const rows = (await computeStats(fakeCtx({ athletes: [x, y, yAgain], lifting_results: [yResult] }), 'Open')).rows;
    expect(rows.map((r) => [r.weight_class, r.total])).toEqual([['89', 300]]);
    expect(clubKey(itemAt(rows, 0).club)).toBe(clubKey('Ong Weightlifting'));
  });

  it.each([
    ['one club and WSO', {}, 1, 1],
    ['one club in two WSOs', { wso: 'Texas' }, 1, 0],
    ['one WSO in two clubs', { club: 'Club Y' }, 0, 1],
    ['two clubs in two WSOs', { club: 'Club Y', wso: 'Texas' }, 0, 0],
  ])('credits a result of either of two entrants to the club and WSO that entered both: %s', async (_what, second, club, wso) => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, memberId: '58', ...second }];
    const { rows } = await computeStats(fakeCtx({ athletes, lifting_results: [{ ...result('John Smith', 130, 170), age: "Open Men's 89kg" }] }), 'Open');
    expect(clubStats(rows, 'Club X', 1).athlete_results).toHaveLength(club);
    expect(wsoStats(rows, athletes as never, 'Ohio').athlete_results).toHaveLength(wso);
  });

  it.each([
    { what: 'two WSOs of one club', second: { wso: 'Texas' }, isLinked: false },
    { what: 'two WSOs of one club, both linked', second: { wso: 'Texas' }, isLinked: true },
    { what: 'two clubs of one WSO', second: { club: 'Club Y' }, isLinked: false },
    { what: 'two clubs of one WSO, both linked', second: { club: 'Club Y' }, isLinked: true },
  ])('lists a performance once when one of its divisions tells the entries apart: $what', async ({ second, isLinked }) => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, memberId: '58', weightClass: '96', ...second }];
    const lifters = {
      lifter_memberships: ['57', '58'].map((membership) => ({ membership, athleteId: 'L1' })),
      lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }],
    };
    for (const { weightClass, club, wso } of athletes) {
      const lifting_results = [`Open Men's ${weightClass}kg`, 'Masters'].map((age) => ({ ...result('John Smith', 130, 170), age, ...(isLinked ? { lifterId: 'L1' } : {}) }));
      const { rows } = await computeStats(fakeCtx({ athletes, lifting_results, ...(isLinked ? lifters : {}) }), 'Open');
      for (const report of [clubStats(rows, club, 1), wsoStats(rows, athletes as never, wso)]) {
        expect(report).toMatchObject({ athlete_results: [{ total: 300 }], total_weight_lifted: 300 });
      }
    }
  });

  it('lists a lifter who entered for two clubs once in each club and once in their WSO', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, club: 'Club Y', weightClass: '96' }];
    const lifting_results = ['89', '96'].map((weightClass) => ({ ...result('John Smith', 130, 170), age: `Open Men's ${weightClass}kg`, lifterId: 'L1' }));
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    for (const report of [clubStats(rows, 'Club X', 1), clubStats(rows, 'Club Y', 1)]) expect(report).toMatchObject({ athlete_results: [{ total: 300 }], gold_medals: 3 });
    expect(wsoStats(rows, athletes as never, 'Ohio')).toMatchObject({ athlete_results: [{ total: 300 }], total_weight_lifted: 300, gold_medals: 6, members: [{ total: 300 }, { total: 300 }] });
  });

  it('lists a lifter who entered for two clubs with two results once for each club in their WSO', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, club: 'Club Y', weightClass: '96' }];
    const lifting_results = [
      { ...result('John Smith', 130, 170), age: "Open Men's 89kg", lifterId: 'L1' },
      { ...result('John Smith', 120, 160), age: "Open Men's 96kg", lifterId: 'L1' },
    ];
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    expect(clubStats(rows, 'Club X', 1)).toMatchObject({ athlete_results: [{ total: 300 }], gold_medals: 3 });
    expect(clubStats(rows, 'Club Y', 1)).toMatchObject({ athlete_results: [{ total: 280 }], gold_medals: 3 });
    expect(wsoStats(rows, athletes as never, 'Ohio')).toMatchObject({ total_athletes: 1, total_weight_lifted: 580, gold_medals: 6, members: [{ total: 300 }, { total: 280 }] });
  });

  it('lists a lifter whose club entered them under two WSOs once in the club and once in each WSO', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, wso: 'Texas' }];
    const lifting_results = [{ ...result('John Smith', 130, 170), age: "Open Men's 89kg", lifterId: 'L1' }];
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    for (const report of [clubStats(rows, 'Club X', 1), wsoStats(rows, athletes as never, 'Ohio'), wsoStats(rows, athletes as never, 'Texas')]) {
      expect(report).toMatchObject({ athlete_results: [{ total: 300 }], total_weight_lifted: 300, gold_medals: 3 });
    }
  });

  it.each([true, false])('keeps a result under a classless division with the club its other division names, when the second club has its own result: %s', async (hasOwn) => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, club: 'Club Y', weightClass: '96' }];
    const lifting_results = [
      ...["Open Men's 89kg", 'Masters'].map((age) => ({ ...result('John Smith', 130, 170), age, lifterId: 'L1' })),
      ...(hasOwn ? [{ ...result('John Smith', 120, 160), age: "Open Men's 96kg", lifterId: 'L1' }] : []),
    ];
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    expect(clubStats(rows, 'Club X', 1).athlete_results.map(({ total }) => total)).toEqual([300]);
    expect(clubStats(rows, 'Club Y', 1).athlete_results.map(({ total }) => total)).toEqual(hasOwn ? [280] : []);
    expect(wsoStats(rows, athletes as never, 'Ohio').members.map(({ total }) => total)).toEqual([300, hasOwn ? 280 : null]);
  });

  it.each([
    { what: 'one class in one WSO', second: {}, age: "Open Men's 89kg", isLinked: true },
    { what: 'one class in two WSOs', second: { wso: 'Texas' }, age: "Open Men's 89kg", isLinked: true },
    { what: 'two classes the division does not tell apart', second: { weightClass: '96' }, age: 'Masters', isLinked: true },
    { what: 'one membership number, not linked yet', second: {}, age: "Open Men's 89kg", isLinked: false },
  ])('credits one result to both clubs its lifter entered for: $what', async ({ second, age, isLinked }) => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, club: 'Club Y', ...second }];
    const lifters = { lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const lifting_results = [{ ...result('John Smith', 130, 170), age, ...(isLinked ? { lifterId: 'L1' } : {}) }];
    const { rows } = await computeStats(fakeCtx({ athletes, lifting_results, ...(isLinked ? lifters : {}) }), 'Open');
    for (const { club, wso } of athletes) {
      expect(clubStats(rows, club, 1)).toMatchObject({ athlete_results: [{ total: 300 }], total_weight_lifted: 300 });
      const report = wsoStats(rows, athletes as never, wso);
      expect(report).toMatchObject({ athlete_results: [{ total: 300 }], total_weight_lifted: 300 });
      expect(report.members.map(({ total }) => total)).toEqual(report.members.map(() => 300));
    }
  });

  it('lists an unlinked performance once beside a known lifter and two more entries of the name', async () => {
    const known = { name: 'John Smith', meet: 'Open', club: 'Club Y', wso: 'Ohio', gender: 'M', weightClass: '81', memberId: '2' };
    const athletes = [known, { ...known, memberId: undefined }, { ...known, club: 'Club X', memberId: undefined }, { ...known, weightClass: '71', memberId: '58' }];
    const lifting_results = ["Open Men's 81kg", 'Open'].map((age) => ({ ...result('John Smith', 70, 90), age }));
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '2', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    expect(wsoStats(rows, athletes as never, 'Ohio')).toMatchObject({ athlete_results: [{ total: 160 }], total_weight_lifted: 160 });
  });

  it('gives a classless medal in the class another division of the same performance names', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, club: 'Club Y', weightClass: '96' }, { ...x, name: 'Bob Lee', club: 'Club Z', memberId: '60' }];
    const lifting_results = [
      ...["Open Men's 89kg", 'Masters'].map((age) => ({ ...result('John Smith', 130, 170), age, lifterId: 'L1' })),
      { ...result('Bob Lee', 120, 160), age: 'Masters' },
    ];
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    expect(clubStats(rows, 'Club X', 1)).toMatchObject({ gold_medals: 6, silver_medals: 0 });
    expect(clubStats(rows, 'Club Z', 1)).toMatchObject({ gold_medals: 0, silver_medals: 3 });
  });

  it('keeps a known lifter’s result from a namesake’s club when one of its divisions is not linked yet', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', wso: 'Ohio', gender: 'M', weightClass: '89', memberId: '57' };
    const athletes = [x, { ...x, club: 'Club Y', wso: 'Texas', memberId: '58' }];
    const lifting_results = [
      { ...result('John Smith', 130, 170), age: "Open Men's 89kg", lifterId: 'L1' },
      { ...result('John Smith', 130, 170), age: 'Masters' },
    ];
    const tables = { athletes, lifting_results, lifter_memberships: [{ membership: '57', athleteId: 'L1' }], lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }] };
    const { rows } = await computeStats(fakeCtx(tables), 'Open');
    expect(rows.map(({ club, total }) => [club, total])).toEqual([['Club X', 300]]);
    expect(wsoStats(rows, athletes as never, 'Texas').athlete_results).toEqual([]);
  });

  it('credits each linked result to the lifter its membership names, even in one class', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', gender: 'M', weightClass: '89', memberId: 'M1' };
    const y = { ...x, club: 'Club Y', memberId: 'M2' };
    const xResult = { ...result('John Smith', 130, 170), age: "Open Men's 89kg", lifterId: 'L1' };
    const yResult = { ...result('John Smith', 120, 150), age: "Open Men's 89kg", lifterId: 'L2' };
    const memberships = [
      { membership: 'M1', athleteId: 'L1' },
      { membership: 'M2', athleteId: 'L2' },
    ];
    const rows = (await computeStats(fakeCtx({ athletes: [x, y], lifting_results: [yResult, xResult], lifter_memberships: memberships, lifter_names: ['L1', 'L2'].map((athleteId) => ({ nameKey: 'john smith', athleteId })) }), 'Open')).rows;
    expect(rows.map((r) => [r.club, r.total, r.placings[2]]).sort()).toEqual([
      ['Club X', 300, 1],
      ['Club Y', 270, 2],
    ]);
  });

  it('keeps a lifter whose meet entry number is another person’s membership number', async () => {
    const x = { name: 'Lori Fox', meet: 'Open', club: 'Club X', gender: 'F', weightClass: '64', memberId: '1166' };
    const xResult = { ...result('Lori Fox', 50, 60), lifterId: 'L1' };
    const tables = {
      athletes: [x],
      lifting_results: [xResult],
      lifter_memberships: [{ membership: '1166', athleteId: 'L2' }],
      lifter_names: [
        { nameKey: 'lori fox', athleteId: 'L1' },
        { nameKey: 'robin goad', athleteId: 'L2' },
      ],
    };
    const rows = (await computeStats(fakeCtx(tables), 'Open')).rows;
    expect(clubStats(rows, 'Club X', 1).athlete_results.map((r) => [r.name, r.total, r.total_medal])).toEqual([['Lori Fox', 110, 'gold']]);
  });

  it('leaves out linked results whose lifters no roster membership names, rather than crediting one entry twice', async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', gender: 'M', weightClass: '89', memberId: 'M1' };
    const y = { ...x, club: 'Club Y', memberId: 'M2' };
    const xResult = { ...result('John Smith', 130, 170), age: "Open Men's 89kg", lifterId: 'L1' };
    const yResult = { ...result('John Smith', 120, 150), age: "Open Men's 89kg", lifterId: 'L2' };
    const rows = (await computeStats(fakeCtx({ athletes: [x, y], lifting_results: [xResult, yResult] }), 'Open')).rows;
    expect(rows).toEqual([]);
  });

  it("reads a linked lifter's previous best from their own results, not another lifter's of the name", async () => {
    const x = { name: 'John Smith', meet: 'Open', club: 'Club X', gender: 'M', weightClass: '89', memberId: 'M1' };
    const today = { ...result('John Smith', 130, 170), age: "Open Men's 89kg", lifterId: 'L1' };
    const ownEarlier = { ...result('John Smith', 120, 160), meet: 'Earlier', date: '2026-01-10', lifterId: 'L1' };
    const othersEarlier = { ...result('John Smith', 160, 200), meet: 'Earlier', date: '2026-02-10', lifterId: 'L2' };
    const rows = (await computeStats(
      fakeCtx({
        athletes: [x],
        lifting_results: [today, ownEarlier, othersEarlier],
        lifter_memberships: [{ membership: 'M1', athleteId: 'L1' }],
        lifter_names: [{ nameKey: 'john smith', athleteId: 'L1' }],
      }),
      'Open',
    )).rows;
    expect(rows.map((r) => [r.total, r.previous_best])).toEqual([[300, 280]]);
    expect(clubStats(rows, 'Club X', 1).total_prs).toBe(1);
  });

  it('leaves a result unassigned when neither of two clubs matches its class', async () => {
    const [x] = lifter('Club X', '+109', "Open Men's 109+kg", 150, 190);
    const [y] = lifter('Club Y', '89', "Open Men's 89kg", 0, 0);
    const [, other] = lifter('Club Z', '96', "Open Men's 96kg", 140, 170);
    expect((await computeStats(fakeCtx({ athletes: [x, y], lifting_results: [other] }), 'Open')).rows).toEqual([]);
  });
});

