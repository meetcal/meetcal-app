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

async function totalMedalsBothWays(athletes: Row[], results: Row[], member: string) {
  const { db, rows } = fakeDb({ athletes, lifting_results: results });
  const stats = (await computeStats({ db } as never, MEET)).rows.filter((row) => row.name.toLowerCase() === member.toLowerCase());
  const clubPage = countMedals(stats.flatMap((row) => [row.placings[2], ...(row.other_divisions ?? []).map((placings) => placings[2])]));
  const [history] = editionMedals(rows('lifting_results').map((row) => toApiLiftingResult(row as never)), rows('athletes') as never, [member]);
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
