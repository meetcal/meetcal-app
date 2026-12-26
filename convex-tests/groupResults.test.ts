import { getFunctionName } from 'convex/server';
import { passes } from '../convex/accessPass';
import { GROUP_REGISTRATION_PAGE_SIZE, histories, registrations, resultTitles, spellings } from '../convex/groupResults';
import { GROUP_HISTORY_BATCH } from '../convex/lib/groupReads';
import { itemAt } from '../convex/lib/json';
import { toApiLiftingResult } from '../convex/lib/results';
import { inDateOrder, wrappedStats } from '../convex/lib/wrapped';
import { groupMedals, groupYears, type GroupYearsAnswer, type GroupLeaderboardAnswer, leaderboard, type LeaderboardAnswer } from '../convex/results';
import { fakeDb, handlerOf } from './support/fakeDb';
import { statusOf } from './support/errors';

const PASSES = [{ current: 'today', previous: null, rotatedAt: Date.UTC(2026, 9, 13) }];
const CLUB = 'Invented Barbell';
const OTHER_CLUB = 'Rival Barbell';

const entered = (name: string, meet: string, extra: Record<string, unknown> = {}) => ({
  memberId: name,
  name,
  age: 25,
  club: CLUB,
  wso: 'Carolina',
  gender: 'Women',
  weightClass: '63',
  entryTotal: 0,
  meet,
  adaptive: false,
  ...extra,
});

const lifted = (name: string, meet: string, date: string, snatch: number[], cj: number[], extra: Record<string, unknown> = {}) => {
  const [snatchBest, cjBest] = [Math.max(0, ...snatch), Math.max(0, ...cj)];
  return {
    eventId: meet,
    meet,
    date,
    name,
    nameKey: name.toLowerCase(),
    age: "Open Women's 63kg",
    bodyWeight: 62,
    snatch1: itemAt(snatch, 0),
    snatch2: itemAt(snatch, 1),
    snatch3: itemAt(snatch, 2),
    snatchBest,
    cj1: itemAt(cj, 0),
    cj2: itemAt(cj, 1),
    cj3: itemAt(cj, 2),
    cjBest,
    total: snatchBest > 0 && cjBest > 0 ? snatchBest + cjBest : 0,
    adaptive: false,
    federation: 'USAW',
    ...extra,
  };
};

const HANDLERS: Record<string, unknown> = {
  'accessPass:passes': passes,
  'groupResults:spellings': spellings,
  'groupResults:registrations': registrations,
  'groupResults:resultTitles': resultTitles,
  'groupResults:histories': histories,
  'results:groupMedals': groupMedals,
};

function world(seed: Record<string, Record<string, unknown>[]>) {
  const { db } = fakeDb({ access_passes: PASSES, ...seed });
  const runQuery = jest.fn(async (ref: unknown, args: unknown) => handlerOf(HANDLERS[getFunctionName(ref as never)])({ db }, args));
  const calls = (name: string) => runQuery.mock.calls.filter(([ref]) => getFunctionName(ref as never) === name);
  const board = (args: Record<string, unknown>) =>
    handlerOf<Record<string, unknown>, LeaderboardAnswer | GroupLeaderboardAnswer>(leaderboard)({ runQuery }, { from: '2026-01-01', to: '2026-12-31', by: 'total', pass: 'today', ...args });
  return {
    calls,
    years: (args: Record<string, unknown>) => handlerOf<Record<string, unknown>, GroupYearsAnswer>(groupYears)({ runQuery }, { pass: 'today', ...args }),
    board,
    ranked: async (args: Record<string, unknown>): Promise<LeaderboardAnswer> => {
      const answer = await board(args);
      if (typeof answer.rows !== 'string') throw new Error('expected text rows');
      return { ...answer, rows: JSON.parse(answer.rows) as LeaderboardAnswer['rows'] };
    },
  };
}

describe('results:groupYears', () => {
  const sharedName = 'Alex Kim';
  const namesakes = (age: string, weightClass: string) => world({
    athletes: [
      entered(sharedName, 'Open', { memberId: '111111' }),
      entered(sharedName, 'Open', { memberId: '222222', club: OTHER_CLUB, wso: 'Florida', weightClass }),
    ],
    lifter_names: ['a', 'b'].map((athleteId) => ({ athleteId, nameKey: 'alex kim' })),
    lifter_memberships: [{ membership: '111111', athleteId: 'a' }, { membership: '222222', athleteId: 'b' }],
    lifting_results: [
      lifted(sharedName, 'Open', '2026-03-01', [70, 0, 0], [90, 0, 0], { age, lifterId: 'a' }),
      lifted(sharedName, 'Open', '2026-03-01', [80, 0, 0], [100, 0, 0], { age, lifterId: 'b' }),
    ],
  });

  it('ranks the entire field and credits only the registered lifter in each club and WSO', async () => {
    const { years, ranked } = namesakes("Open Women's 63kg", '63');
    for (const [group, best, gold] of [
      [{ club: CLUB }, 160, 0], [{ wso: 'Carolina' }, 160, 0], [{ club: OTHER_CLUB }, 180, 1], [{ wso: 'Florida' }, 180, 1],
    ] as const) {
      const report = await years({ ...group, medals: true, topLifters: true });
      expect(report.years).toMatchObject([{
        athletes: 1, results: 1, best_total: best, weight_lifted: best, medals: { gold, silver: 1 - gold, bronze: 0 },
      }]);
      expect(report.top_lifters).toMatchObject([{ name: sharedName, best_total: best, results: 1 }]);
      expect((await ranked(group)).rows.map((row) => row.value)).toEqual([best]);
    }
  });

  it.each([true, false])('does not give an unlinked result to two groups (verified memberships %s)', async (verified) => {
    const shared = lifted(sharedName, 'Open Results', '2026-03-01', [70, 0, 0], [90, 0, 0]);
    const seed = {
      meet_result_titles: [{ meet: 'Open', title: 'Open Results' }],
      lifter_names: ['a', 'b'].map((athleteId) => ({ athleteId, nameKey: 'alex kim' })),
      lifter_memberships: verified ? [{ membership: '111111', athleteId: 'a' }, { membership: '222222', athleteId: 'b' }] : [],
      lifting_results: [shared],
    };
    const first = entered(sharedName, 'Open', { memberId: '111111' });
    const second = entered(' ALEX   KIM ', 'Open', { memberId: '222222', club: OTHER_CLUB, wso: 'Florida' });
    const { years, ranked } = world({ ...seed, athletes: [first, second] });
    for (const group of [{ club: CLUB }, { wso: 'Carolina' }, { club: OTHER_CLUB }, { wso: 'Florida' }]) {
      expect(await years({ ...group, medals: true, topLifters: true })).toEqual({ years: [], top_lifters: [] });
      expect((await ranked(group)).rows).toEqual([]);
    }
    const unique = world({ ...seed, athletes: [first, first] });
    expect((await unique.years({ club: CLUB, medals: true })).years).toMatchObject([
      { results: 1, best_total: 160, medals: { gold: 1 } },
    ]);
  });

  it('counts the newest meet of a group’s only entrant of that name before it is linked', async () => {
    const { years, ranked } = world({
      athletes: [entered('Ann Lee', 'Fall Open', { memberId: '111111' }), entered('Ann Lee', 'Winter Open', { memberId: '111111' })],
      lifters: [{ athleteId: 'a', name: 'Ann Lee', nameKey: 'ann lee', seenAt: '2026-01-01' }],
      lifter_names: [{ athleteId: 'a', nameKey: 'ann lee' }],
      lifter_memberships: [{ membership: '111111', athleteId: 'a' }],
      lifting_results: [
        lifted('Ann Lee', 'Fall Open', '2026-10-01', [70, 0, 0], [90, 0, 0], { lifterId: 'a' }),
        lifted('Ann Lee', 'Winter Open', '2026-12-01', [75, 0, 0], [95, 0, 0]),
      ],
    });
    const report = await years({ club: CLUB, medals: true, topLifters: true });
    expect(report.years).toMatchObject([{ athletes: 1, meets: 2, results: 2, best_total: 170, total_prs: 1, medals: { gold: 2 } }]);
    expect(report.top_lifters).toMatchObject([{ name: 'Ann Lee', best_total: 170, results: 2 }]);
    expect((await ranked({ club: CLUB })).rows.map((row) => row.value)).toEqual([170]);
  });

  const fallThenWinter = (winterEntry: Record<string, unknown>, fallTotals: [number, number], winterTotals: [number, number], winterResult: Record<string, unknown> = {}) => world({
    athletes: [entered(sharedName, 'Fall Open', { memberId: '111111' }), entered(sharedName, 'Winter Open', winterEntry)],
    lifter_names: ['a', 'b'].map((athleteId) => ({ athleteId, nameKey: 'alex kim' })),
    lifter_memberships: [{ membership: '111111', athleteId: 'a' }, { membership: '222222', athleteId: 'b' }],
    lifting_results: [
      lifted(sharedName, 'Fall Open', '2026-10-01', [fallTotals[0], 0, 0], [fallTotals[1], 0, 0], { lifterId: 'a' }),
      lifted(sharedName, 'Winter Open', '2026-12-01', [winterTotals[0], 0, 0], [winterTotals[1], 0, 0], winterResult),
    ],
  });

  it.each([
    ['names nobody', '57', 2],
    ['names another lifter', '222222', 1],
  ])('keeps a namesake’s unlinked result apart when their start-list number %s', async (_what, memberId, inClub) => {
    const otherClub = inClub === 1 ? { club: OTHER_CLUB } : {};
    const { years } = fallThenWinter({ memberId, ...otherClub }, [120, 150], [60, 80]);
    const report = await years({ club: CLUB, topLifters: true });
    expect(report.years).toMatchObject([{ athletes: inClub, results: inClub, best_total: 270 }]);
    expect(report.top_lifters?.map((lifter) => lifter.best_total)).toEqual([270, 140].slice(0, inClub));
    if (inClub === 1) expect((await years({ club: OTHER_CLUB })).years).toMatchObject([{ athletes: 1, best_total: 140 }]);
  });

  it.each([['Men’s', "Open Men's 89kg"], ['Women’s', "Open Women's 63kg"]])('credits neither club with an unlinked %s result when both entered that name at the meet', async (_what, age) => {
    const { years, ranked } = world({
      athletes: [
        entered(sharedName, 'Fall Open', { memberId: '111111' }), entered(sharedName, 'Winter Open', { memberId: '111111' }),
        entered(sharedName, 'Winter Open', { memberId: '57', club: OTHER_CLUB }),
      ],
      lifters: [{ athleteId: 'a', name: sharedName, nameKey: 'alex kim', gender: 'Women', seenAt: '2026-01-01' }],
      lifter_names: [{ athleteId: 'a', nameKey: 'alex kim' }],
      lifter_memberships: [{ membership: '111111', athleteId: 'a' }],
      lifting_results: [
        lifted(sharedName, 'Fall Open', '2026-10-01', [70, 0, 0], [90, 0, 0], { lifterId: 'a' }),
        lifted(sharedName, 'Winter Open', '2026-12-01', [120, 0, 0], [150, 0, 0], { age }),
      ],
    });
    expect((await years({ club: CLUB })).years).toMatchObject([{ athletes: 1, results: 1, best_total: 160 }]);
    expect((await ranked({ club: CLUB })).rows.map((row) => row.value)).toEqual([160]);
  });

  it.each([
    ['leaves out', 'the known lifter', '111111', [160]],
    ['credits', 'a number that names nobody', '57', [270, 160]],
  ])('%s a result matched to someone else of the name when the club entered %s', async (_what, _who, memberId, totals) => {
    const report = await fallThenWinter({ memberId }, [70, 90], [120, 150], { lifterMatch: 'manual' }).years({ club: CLUB, topLifters: true });
    expect(report.top_lifters?.map((lifter) => lifter.best_total)).toEqual(totals);
  });

  it.each([
    ['one club and WSO', {}, true, true],
    ['one club in two WSOs', { wso: 'Florida' }, true, false],
    ['one WSO in two clubs', { club: OTHER_CLUB }, false, true],
    ['two clubs in two WSOs', { club: OTHER_CLUB, wso: 'Florida' }, false, false],
  ])('credits an unlinked result to every group that entered both people of a name: %s', async (_what, second, club, wso) => {
    const { years } = world({
      athletes: [entered(sharedName, 'Open', { memberId: '57' }), entered(sharedName, 'Open', { memberId: '58', ...second })],
      lifting_results: [lifted(sharedName, 'Open', '2026-03-01', [70, 0, 0], [90, 0, 0])],
    });
    const credited = [{ athletes: 1, best_total: 160 }];
    expect((await years({ club: CLUB })).years).toMatchObject(club ? credited : []);
    expect((await years({ wso: 'Carolina' })).years).toMatchObject(wso ? credited : []);
  });

  it('reads the rosters of many small meets in one query', async () => {
    const meets = Array.from({ length: 30 }, (_, index) => `Open ${index}`);
    const { years, calls } = world({
      athletes: meets.map((meet) => entered('Ann Lee', meet)),
      lifting_results: meets.map((meet) => lifted('Ann Lee', meet, '2026-03-01', [70, 0, 0], [90, 0, 0])),
    });
    await years({ club: CLUB });
    expect(calls('groupResults:resultTitles')).toHaveLength(1);
  });

  it('uses each namesake’s own roster weight class when a division omits the class', async () => {
    const { years } = namesakes('Open', '69');
    for (const club of [CLUB, OTHER_CLUB]) {
      expect((await years({ club, medals: true })).years).toMatchObject([{ medals: { gold: 1, silver: 0, bronze: 0 } }]);
    }
  });

  it('limits credited medals to the date range and rejects reversed dates', async () => {
    const { years } = world({
      athletes: [entered('Ada', 'Open')],
      lifting_results: [
        lifted('Ada', 'Open', '2026-01-02', [70, 0, 0], [90, 0, 0]),
        lifted('Ada', 'Open', '2026-12-01', [85, 0, 0], [100, 0, 0], { age: "Open Women's 69kg" }),
      ],
    });
    const from = '2026-01-01';
    const to = '2026-01-31';
    expect((await years({ club: CLUB, medals: true, from, to })).years).toMatchObject([{ results: 1, medals: { gold: 1 } }]);
    expect(await statusOf(years({ club: CLUB, from: to, to: from }))).toBe(400);
  });

  it('gives a group of one the figures Weightlifting Wrapped gives the lifter, for duplicated and implausible rows too', async () => {
    const rows = [
      lifted('Ada', 'Spring Open', '2026-03-01', [70, -75, 75], [90, 95, -100]),
      lifted('Ada', 'Spring Open', '2026-03-01', [70, -75, 75], [90, 95, -100], { age: "Junior Women's 63kg" }),
      lifted('Ada', 'Summer Open', '2026-06-01', [72, 76, -78], [92, 96, 98]),
      lifted('Ada', 'Summer Open', '2026-08-01', [72, 77, -78], [92, 97, -99]),
      lifted('Ada', 'Typo Open', '2026-09-01', [63, 633, 65], [90, 95, 100]),
      lifted('Ada', 'Fall Open', '2026-10-01', [70, 74, -76], [90, 100, -102]),
    ];
    const meets = [...new Set(rows.map((row) => row.meet))];
    const answer = await world({ athletes: meets.map((meet) => entered('Ada', meet)), lifting_results: rows }).years({ club: CLUB });

    const stats = wrappedStats(inDateOrder(rows.map((row, i) => toApiLiftingResult({ ...row, _id: `lifting_results:${i}`, _creationTime: i } as never))));
    expect(stats.totalMeets).toBe(4);
    expect(answer).toEqual({
      top_lifters: null,
      years: [
        {
          year: '2026',
          athletes: 1,
          meets: stats.totalMeets,
          results: 4,
          make_rate: stats.makePercentage,
          weight_lifted: stats.totalWeightLifted,
          best_snatch: stats.bestSnatch,
          best_cj: stats.bestCleanJerk,
          best_total: stats.bestTotal,
          average_total: stats.averageTotal,
          top_meet: stats.topMeet,
          total_prs: 1,
          medals: null,
        },
      ],
    });
  });

  it('keeps two lifters of the same numbers on one day apart, and one lifter’s name spellings together', async () => {
    const same = [[70, 0, 0], [90, 0, 0]] as const;
    const answer = await world({
      athletes: [entered('Ada', 'Open'), entered('Bea', 'Open'), entered(' ada ', 'Later')],
      lifting_results: [lifted('Ada', 'Open', '2026-03-01', [...same[0]], [...same[1]]), lifted('Bea', 'Open', '2026-03-01', [...same[0]], [...same[1]]), lifted('Ada', 'Later', '2026-05-01', [60, 0, 0], [80, 0, 0])],
    }).years({ wso: 'Carolina' });
    expect(answer.years).toMatchObject([{ athletes: 2, meets: 2, results: 3, weight_lifted: 460, best_total: 160, average_total: (160 + 160 + 140) / 3, top_meet: 'Open' }]);
  });

  it('counts a result only when its lifter entered that meet for the group, in every spelling of the club', async () => {
    const { years, ranked } = world({
      meets: [],
      athletes: [entered('Ada', 'Open'), entered('Ada', 'Rival Open', { club: OTHER_CLUB, wso: 'Florida' }), entered('Bea', 'Open', { club: OTHER_CLUB, wso: 'Florida' })],
      lifting_results: [
        lifted('Ada', 'OPEN', '2026-03-01', [70, 0, 0], [90, 0, 0]),
        lifted('Ada', 'Rival Open', '2026-04-01', [90, 0, 0], [110, 0, 0]),
        lifted('Ada', 'Never Entered', '2026-05-01', [95, 0, 0], [115, 0, 0]),
        lifted('Bea', 'Open', '2026-03-01', [100, 0, 0], [120, 0, 0]),
      ],
    });
    for (const group of [{ club: CLUB }, { wso: 'Carolina' }]) {
      expect((await years(group)).years).toMatchObject([{ athletes: 1, results: 1, best_total: 160, total_prs: 0 }]);
      expect((await ranked(group)).rows.map((row) => [row.name, row.value])).toEqual([['Ada', 160]]);
    }
  });

  it('counts an event whose results were published under two linked titles, in the years and the leaderboard', async () => {
    const EVENT = '2026 Invented Games';
    const seed = {
      meet_result_titles: [
        { meet: EVENT, title: 'The 2026 Invented Junior Games, Powered by Nobody' },
        { meet: EVENT, title: 'The 2026 Invented Senior Games' },
      ],
      athletes: [entered('Ada', EVENT), entered('Bea', EVENT), entered('Cat', EVENT, { club: OTHER_CLUB })],
      lifting_results: [
        lifted('Ada', 'The 2026 Invented Junior Games, Powered by Nobody', '2026-06-01', [70, 0, 0], [90, 0, 0]),
        lifted('Bea', 'The 2026 INVENTED Senior Games', '2026-06-03', [80, 0, 0], [100, 0, 0]),
        lifted('Cat', 'The 2026 Invented Senior Games', '2026-06-03', [81, 0, 0], [101, 0, 0]),
      ],
    };
    const { years, ranked } = world(seed);
    expect((await years({ club: CLUB })).years).toMatchObject([{ athletes: 2, meets: 2, results: 2 }]);
    expect((await ranked({ club: CLUB })).rows.map((row) => row.name)).toEqual(['Bea', 'Ada']);
  });

  it('counts a total PR against the lifter’s whole history, not only the group’s meets or the range', async () => {
    const { years } = world({
      athletes: [entered('Ada', 'Second'), entered('Ada', 'Fourth')],
      lifting_results: [
        lifted('Ada', 'First', '2025-01-01', [80, 0, 0], [100, 0, 0]),
        lifted('Ada', 'Second', '2026-01-01', [79, 0, 0], [100, 0, 0]),
        lifted('Ada', 'Third', '2026-02-01', [82, 0, 0], [100, 0, 0]),
        lifted('Ada', 'Fourth', '2026-03-01', [83, 0, 0], [100, 0, 0]),
      ],
    });
    expect((await years({ club: CLUB, from: '2026-01-01', to: '2026-12-31' })).years).toMatchObject([{ results: 2, total_prs: 1 }]);
    expect((await years({ club: CLUB, from: '2026-01-01', to: '2026-02-28' })).years).toMatchObject([{ results: 1, total_prs: 0 }]);
  });

  it('gives medals at a linked results title whose divisions name no weight class, by the entries of the meet it belongs to', async () => {
    const EVENT = '2026 Invented Games';
    const TITLE = 'The 2026 Invented Senior Games';
    const inOpen = { age: 'Open' };
    const { years } = world({
      meet_result_titles: [{ meet: EVENT, title: TITLE }],
      athletes: [entered('Ada', EVENT), entered('Bea', EVENT, { weightClass: '69' }), entered('Cat', EVENT, { club: OTHER_CLUB })],
      lifting_results: [
        lifted('Ada', TITLE, '2026-06-03', [70, 0, 0], [90, 0, 0], inOpen),
        lifted('Bea', TITLE, '2026-06-03', [60, 0, 0], [80, 0, 0], inOpen),
        lifted('Cat', TITLE, '2026-06-03', [80, 0, 0], [100, 0, 0], inOpen),
      ],
    });
    expect((await years({ club: CLUB, medals: true })).years).toMatchObject([{ medals: { gold: 1, silver: 1, bronze: 0 } }]);
  });

  it('answers each year’s medals and the top lifters when asked', async () => {
    const { years } = world({
      athletes: [entered('Ada', 'Open'), entered('Bea', 'Open'), entered('Cat', 'Open', { club: OTHER_CLUB })],
      lifting_results: [
        lifted('Ada', 'Open', '2025-03-01', [70, 0, 0], [90, 0, 0]),
        lifted('Cat', 'Open', '2025-03-01', [71, 0, 0], [91, 0, 0]),
        lifted('Ada', 'Open', '2026-03-01', [75, 0, 0], [95, 0, 0]),
        lifted('Bea', 'Open', '2026-03-01', [60, 0, 0], [80, 0, 0]),
        lifted('Cat', 'Open', '2024-03-01', [71, 0, 0], [91, 0, 0]),
      ],
    });
    const answer = await years({ club: CLUB, medals: true, topLifters: true });
    expect(answer.years.map(({ year, medals }) => [year, medals])).toEqual([
      ['2025', { gold: 0, silver: 1, bronze: 0 }],
      ['2026', { gold: 1, silver: 1, bronze: 0 }],
    ]);
    expect(answer.top_lifters).toEqual([
      { name: 'Ada', best_total: 170, age: "Open Women's 63kg", date: '2026-03-01', best_sinclair: expect.any(Number), best_qpoints: expect.any(Number), results: 2, first: '2025-03-01', latest: '2026-03-01' },
      expect.objectContaining({ name: 'Bea', best_total: 140, results: 1 }),
    ]);
  });

  it.each([
    ['the open copy first', ["Open Women's 63kg", "Women's 16-17 Age Group 63kg"]],
    ['the youth copy first', ["Women's 16-17 Age Group 63kg", "Open Women's 63kg"]],
    ['the open copy after one that names no gender', ['Exhibition', "Open Women's 63kg"]],
    ['the open copy before one that names no gender', ["Open Women's 63kg", 'Exhibition']],
  ])('scores a result published under two divisions by the one that scores, %s', async (_, ages) => {
    const { years } = world({
      athletes: [entered('Ada', 'Open')],
      lifting_results: ages.map((age) => lifted('Ada', 'Open', '2026-03-01', [80, 0, 0], [100, 0, 0], { age })),
    });
    const [ada] = (await years({ club: CLUB, topLifters: true })).top_lifters ?? [];
    expect(ada).toMatchObject({ name: 'Ada', best_total: 180, results: 1, first: '2026-03-01', latest: '2026-03-01' });
    expect(ada?.best_sinclair).toBeCloseTo(238.4, 0);
    expect(ada?.best_qpoints).toBeCloseTo(247.34, 1);
  });

  it('ranks the top lifters by the results the years count, and by no others', async () => {
    const { years } = world({
      athletes: [entered('Ada', 'Open'), entered('Bea', 'Open'), entered('Mo', 'Open', { gender: 'Men' })],
      lifting_results: [
        lifted('Ada', 'Open', '2026-03-01', [80, 0, 0], [100, 0, 0]),
        lifted('Bea', 'Open', '2026-03-01', [90, 0, 0], [-110, -110, -110], { total: 90 }),
        lifted('Mo', 'Open', '2026-03-01', [235, 0, 0], [280, 0, 0], { age: "Open Men's +110kg", bodyWeight: 170 }),
      ],
    });
    const answer = await years({ club: CLUB, topLifters: true });
    expect(answer.years).toMatchObject([{ athletes: 2, results: 2, best_total: 515 }]);
    expect(answer.top_lifters?.map((lifter) => [lifter.name, lifter.best_total, lifter.results])).toEqual([
      ['Mo', 515, 1],
      ['Ada', 180, 1],
    ]);
    expect(answer.top_lifters?.[0]).toMatchObject({ best_sinclair: expect.any(Number), best_qpoints: expect.any(Number) });
  });

  it('answers no make rate for a year in which no attempt was recorded, and 0 when every attempt was missed', async () => {
    const { years } = world({
      athletes: [entered('Ada', 'Open')],
      lifting_results: [
        lifted('Ada', 'Open', '2025-03-01', [0, 0, 0], [0, 0, 0], { snatchBest: 80, cjBest: 100, total: 180 }),
        lifted('Ada', 'Open', '2026-03-01', [-80, -80, -80], [-100, -100, -100]),
      ],
    });
    expect((await years({ club: CLUB })).years.map(({ year, make_rate }) => [year, make_rate])).toEqual([
      ['2025', null],
      ['2026', 0],
    ]);
  });

  it('reads every page of registrations and every batch of names', async () => {
    const LIFTERS = GROUP_HISTORY_BATCH + 10;
    const { years, calls } = world({
      athletes: Array.from({ length: GROUP_REGISTRATION_PAGE_SIZE + LIFTERS }, (_, i) => entered(`Lifter ${i % LIFTERS}`, 'Open')),
      lifting_results: Array.from({ length: LIFTERS }, (_, i) => lifted(`Lifter ${i}`, 'Open', '2026-03-01', [50 + i, 0, 0], [90, 0, 0])),
    });
    expect((await years({ wso: 'Carolina' })).years).toMatchObject([{ athletes: LIFTERS, meets: 1, results: LIFTERS }]);
    expect(calls('groupResults:registrations')).toHaveLength(2);
    expect(calls('groupResults:histories')).toHaveLength(2);
  });

  it('refuses a read with no pass before reading, no group or two, a bad date, and a group nobody entered for', async () => {
    const { years, calls } = world({});
    expect(await statusOf(years({ club: CLUB, pass: undefined }))).toBe(401);
    expect(calls('groupResults:spellings')).toHaveLength(0);
    expect(await statusOf(years({}))).toBe(400);
    expect(await statusOf(years({ club: CLUB, wso: 'Carolina' }))).toBe(400);
    expect(await statusOf(years({ club: ' ' }))).toBe(400);
    expect(await statusOf(years({ club: CLUB, from: '2026-02-30' }))).toBe(400);
    expect(await statusOf(years({ club: CLUB }))).toBe(404);
  });
});

describe('results:leaderboard for a group', () => {
  it('has no limit on the range or the rows, ranks by the public rules, and names the federations it read', async () => {
    const LIFTERS = 510;
    const { ranked } = world({
      athletes: [...Array.from({ length: LIFTERS }, (_, i) => entered(`Lifter ${i}`, 'Open')), entered('Mo', 'Open', { gender: 'Men' })],
      lifting_results: [
        ...Array.from({ length: LIFTERS }, (_, i) => lifted(`Lifter ${i}`, 'Open', '2016-03-01', [50 + (i % 40), 0, 0], [90, 0, 0])),
        lifted('Mo', 'Open', '2026-03-01', [140, 0, 0], [170, 0, 0], { age: "Open Men's 89kg", bodyWeight: 88 }),
      ],
    });
    const everyone = await ranked({ club: CLUB, from: '2010-01-01', limit: 5000 });
    expect(everyone.rows).toHaveLength(LIFTERS + 1);
    expect(everyone.federations).toEqual(['USAW']);
    expect((await ranked({ club: CLUB, from: '2010-01-01', gender: 'Men' })).rows.map((row) => row.name)).toEqual(['Mo']);
    expect((await ranked({ wso: 'Carolina', from: '2010-01-01', limit: 2 })).rows).toHaveLength(2);
  });

  it('answers a group’s rows as text, since a Convex list may hold only 8,192 of them and a group has no row limit', async () => {
    const { board } = world({ athletes: [entered('Ada', 'Open')], lifting_results: [lifted('Ada', 'Open', '2026-03-01', [70, 0, 0], [90, 0, 0])] });
    expect((await board({ club: CLUB })).rows).toEqual(expect.any(String));
  });

  it('refuses a club with a WSO, a range that ends before it starts, and a group nobody entered for', async () => {
    const { ranked } = world({});
    expect(await statusOf(ranked({ club: CLUB, wso: 'Carolina' }))).toBe(400);
    expect(await statusOf(ranked({ club: CLUB, to: '2025-01-01' }))).toBe(400);
    expect(await statusOf(ranked({ club: CLUB, limit: 0 }))).toBe(400);
    expect(await statusOf(ranked({ wso: 'Nowhere' }))).toBe(404);
  });
});
