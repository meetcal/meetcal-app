import { clubStats, computeStats } from '../convex/lib/clubStats';
import { countMedals } from '../convex/lib/medals';
import { editionMedals } from '../convex/lib/placings';
import { toApiLiftingResult } from '../convex/lib/results';
import { fakeDb } from './support/fakeDb';

type Row = Record<string, unknown>;

const MEET = 'Open';
const DAY = '2026-06-20';
const OPEN_64 = "Open Women's 64kg";
const JUNIOR_64 = "Junior Women's 64kg";

const entrant = (name: string, club = name, weightClass = '64'): Row => ({ name, meet: MEET, club, gender: 'F', weightClass });

function result(name: string, age: string, snatches: [number, number, number], cjs: [number, number, number], extra: Row = {}): Row {
  const [snatchBest, cjBest] = [Math.max(0, ...snatches), Math.max(0, ...cjs)];
  return {
    name,
    nameKey: name.toLowerCase(),
    meet: MEET,
    date: DAY,
    age,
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
    ...extra,
  };
}

const THIS_YEAR = { name: MEET, startDate: DAY, endDate: DAY };

async function totalMedalsBothWays(athletes: Row[], results: Row[], member: string) {
  const { db, rows } = fakeDb({ meets: [THIS_YEAR], athletes, lifting_results: results });
  const stats = (await computeStats({ db } as never, MEET)).rows.filter((row) => row.name.toLowerCase() === member.toLowerCase());
  const clubPage = countMedals(stats.flatMap((row) => [row.placings[2], ...(row.other_divisions ?? []).map((placings) => placings[2])]));
  const editions = editionMedals(rows('lifting_results').map((row) => toApiLiftingResult(row as never)), rows('athletes') as never, [member]);
  const history = editions.find(({ year }) => year === DAY.slice(0, 4));
  return { clubPage, history: { gold: history?.gold, silver: history?.silver, bronze: history?.bronze } };
}

describe('a club page and a medal history give one meet the same total medals (#757)', () => {
  const athletes = ['Typo', 'Ada', 'Bea', 'Cy', 'Dee'].map((name) => entrant(name));

  it('gives a source error no place, so the lifter behind it wins', async () => {
    const results = [result('Typo', OPEN_64, [-63, 633, 65], [80, 85, 90]), result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0])];
    const none = { gold: 0, silver: 0, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Typo')).toEqual({ clubPage: none, history: none });
    const gold = { gold: 1, silver: 0, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Ada')).toEqual({ clubPage: gold, history: gold });
  });

  it('gives a total no place when the source has no snatch for it', async () => {
    const results = [result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], { snatchBest: undefined })];
    const none = { gold: 0, silver: 0, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Ada')).toEqual({ clubPage: none, history: none });
  });

  it('counts one edition of a title that is reused every year, and ranks nobody against another year', async () => {
    const results = [
      result('Ada', JUNIOR_64, [70, 0, 0], [90, 0, 0], { date: '2024-06-22' }),
      result('Ada', OPEN_64, [95, 0, 0], [115, 0, 0], { date: '2025-06-21' }),
      result('Ada', OPEN_64, [80, 0, 0], [100, 0, 0]),
      result('Bea', OPEN_64, [90, 0, 0], [110, 0, 0]),
    ];
    const silver = { gold: 0, silver: 1, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Ada')).toEqual({ clubPage: silver, history: silver });
    const gold = { gold: 1, silver: 0, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Bea')).toEqual({ clubPage: gold, history: gold });
  });

  it('counts the medal of every division a lifter places in', async () => {
    const results = [
      result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0]),
      result('Ada', JUNIOR_64, [88, 0, 0], [108, 0, 0]),
      result('Bea', OPEN_64, [80, 0, 0], [100, 0, 0]),
      result('Bea', JUNIOR_64, [92, 0, 0], [112, 0, 0]),
    ];
    const both = { gold: 1, silver: 1, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Ada')).toEqual({ clubPage: both, history: both });
    expect(await totalMedalsBothWays(athletes, results, 'Bea')).toEqual({ clubPage: both, history: both });
  });

  it('reads two spellings of one division as one', async () => {
    const results = [result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0]), result('Bea', "OPEN  Women's 64KG", [80, 0, 0], [100, 0, 0])];
    const silver = { gold: 0, silver: 1, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Bea')).toEqual({ clubPage: silver, history: silver });
  });

  it.each([['first', false], ['last', true]])('ranks a lifter with two equal totals by the row that places ahead, listed %s', async (_, reversed) => {
    const lighterJerk = result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0]);
    const heavierJerk = result('Ada', OPEN_64, [85, 0, 0], [115, 0, 0]);
    const rival = result('Bea', OPEN_64, [88, 0, 0], [112, 0, 0]);
    const results = reversed ? [heavierJerk, rival, lighterJerk] : [lighterJerk, rival, heavierJerk];
    const gold = { gold: 1, silver: 0, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Ada')).toEqual({ clubPage: gold, history: gold });
  });

  it('gives a performance one place when one of its two rows is not linked yet', async () => {
    const row = (extra: Row = {}) => result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], extra);
    const results = [row({ lifterId: 'ada' }), row(), result('Bea', OPEN_64, [80, 0, 0], [100, 0, 0])];
    const silver = { gold: 0, silver: 1, bronze: 0 };
    expect(await totalMedalsBothWays(athletes, results, 'Bea')).toEqual({ clubPage: silver, history: silver });
  });

  it('places a classless division by the same roster entry', async () => {
    const roster = [entrant('Ada', 'North', '71'), entrant('Ada', 'North', '58'), entrant('Bea', 'South', '71')];
    const results = [result('Ada', 'Open Women', [70, 0, 0], [90, 0, 0]), result('Bea', 'Open Women', [80, 0, 0], [100, 0, 0])];
    const gold = { gold: 1, silver: 0, bronze: 0 };
    expect(await totalMedalsBothWays(roster, results, 'Ada')).toEqual({ clubPage: gold, history: gold });
    expect(await totalMedalsBothWays(roster, results, 'Bea')).toEqual({ clubPage: gold, history: gold });
  });
});

it('a club counts the snatch, clean & jerk and total medals of a second division, and lists the lifter once with the better result', async () => {
  const { db } = fakeDb({
    athletes: [entrant('Ada', 'North'), entrant('Bea', 'South')],
    lifting_results: [
      result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0]),
      result('Bea', OPEN_64, [95, 0, 0], [115, 0, 0]),
      result('Ada', JUNIOR_64, [88, 0, 0], [108, 0, 0]),
    ],
  });
  const stats = clubStats((await computeStats({ db } as never, MEET)).rows, 'North', 1);
  expect(stats).toMatchObject({ gold_medals: 3, silver_medals: 3, bronze_medals: 0, total_weight_lifted: 200 });
  expect(stats.athlete_results.map((row) => [row.name, row.total, row.total_medal])).toEqual([['Ada', 200, 'silver']]);
});

async function clubPageOf(club: string, tables: Record<string, Row[]>) {
  const { db } = fakeDb({ meets: [THIS_YEAR], ...tables });
  return clubStats((await computeStats({ db } as never, MEET)).rows, club, 1);
}

it('an upcoming meet shows no medals of the editions before it', async () => {
  const lastYear = result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], { date: '2025-06-21' });
  expect(await clubPageOf('North', { athletes: [entrant('Ada', 'North')], lifting_results: [lastYear] })).toMatchObject({ gold_medals: 0, athlete_results: [] });
});

it('a meet with no record of its own shows its newest edition', async () => {
  const results = [result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], { date: '2024-06-21' }), result('Ada', OPEN_64, [80, 0, 0], [100, 0, 0], { date: '2025-06-21' })];
  expect(await clubPageOf('North', { meets: [], athletes: [entrant('Ada', 'North')], lifting_results: results })).toMatchObject({ gold_medals: 3, total_weight_lifted: 180 });
});

it('a lifter entered for two clubs wins for each club the medals of its own entry', async () => {
  const tables = {
    athletes: [entrant('Ada', 'North', '64'), entrant('Ada', 'South', '71')].map((entry) => ({ ...entry, memberId: '7' })),
    lifter_memberships: [{ membership: '7', athleteId: 'ada' }], lifter_names: [{ nameKey: 'ada', athleteId: 'ada' }],
    lifting_results: [result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], { lifterId: 'ada' }), result('Ada', "Open Women's 71kg", [80, 0, 0], [100, 0, 0], { lifterId: 'ada' })],
  };
  expect(await clubPageOf('North', tables)).toMatchObject({ gold_medals: 3, total_weight_lifted: 200 });
  expect(await clubPageOf('South', tables)).toMatchObject({ gold_medals: 3, total_weight_lifted: 180 });
});

it('ranks a meet across New Year as one edition', async () => {
  const meets = [{ name: MEET, startDate: '2025-12-30', endDate: '2026-01-02' }];
  const lifting_results = [result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], { date: '2025-12-31' }), result('Bea', OPEN_64, [95, 0, 0], [115, 0, 0], { date: '2026-01-02' })];
  const tables = { meets, athletes: [entrant('Ada', 'North'), entrant('Bea', 'South')], lifting_results };
  expect(await clubPageOf('North', tables)).toMatchObject({ gold_medals: 0, silver_medals: 3 });
  expect(await clubPageOf('South', tables)).toMatchObject({ gold_medals: 3, silver_medals: 0 });
});

it('lists a lifter once for a club whose name is spelled two ways', async () => {
  const athletes = [entrant('Ada', 'ONG Weightlifting', '64'), entrant('Ada', 'Ong  weightlifting', '71')].map((entry) => ({ ...entry, memberId: '7' }));
  const lifting_results = [result('Ada', OPEN_64, [90, 0, 0], [110, 0, 0], { lifterId: 'ada' }), result('Ada', "Open Women's 71kg", [80, 0, 0], [100, 0, 0], { lifterId: 'ada' })];
  const { db } = fakeDb({ meets: [THIS_YEAR], athletes, lifter_memberships: [{ membership: '7', athleteId: 'ada' }], lifter_names: [{ nameKey: 'ada', athleteId: 'ada' }], lifting_results });
  expect((await computeStats({ db } as never, MEET)).rows.map((row) => row.name)).toEqual(['Ada']);
});

it('lists a lifter with the result that can be real, and with the later of two equal totals', async () => {
  const typo = result('Ada', JUNIOR_64, [-63, 633, 65], [80, 85, 90]);
  const [first, second] = [result('Ada', OPEN_64, [60, 0, 0], [80, 0, 0]), result('Ada', "Senior Women's 64kg", [58, 0, 0], [82, 0, 0], { date: '2026-06-21' })];
  const shown = async (results: Row[]) => (await clubPageOf('North', { athletes: [entrant('Ada', 'North')], lifting_results: results })).athlete_results.map((row) => row.snatch_best);
  expect(await shown([typo, first])).toEqual([60]);
  expect(await shown([first, second])).toEqual([58]);
  expect(await shown([second, first])).toEqual([58]);
});

it('a medal history gives the titles of one year their own medals', () => {
  const rows = ['Open Day 1', 'Open Day 2'].map((meet, i) => toApiLiftingResult(result(i === 0 ? 'Ada' : 'Bea', OPEN_64, [80 + i, 0, 0], [100, 0, 0], { meet }) as never));
  expect(editionMedals(rows, [], ['Ada', 'Bea'])).toEqual([{ year: '2026', gold: 2, silver: 0, bronze: 0 }]);
});
