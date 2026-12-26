import { classLimit } from '../convex/lib/weightClass';
import { getFunctionName } from 'convex/server';
import { ConvexError } from 'convex/values';
import { passes } from '../convex/accessPass';
import { setPremiumModeForTests } from '../convex/lib/access';
import {
  AGE_FACTORS_MEN,
  AGE_FACTORS_WOMEN,
  ageFactor,
  checkEliteArgs,
  type EliteMember,
  groupOfAge,
  latestRegistration,
  type MemberResult,
  peopleOfNumber,
  qmasters,
  rankAll,
  registrationGender,
  scoreResult,
  standardFor,
  standardTables,
  type EliteAnswer,
  withoutLotNumberRepeats,
} from '../convex/lib/elite';
import { qpoints, type RankedFields, sinclair } from '../convex/lib/leaderboard';
import {
  ELITE_HISTORY_BATCH,
  ELITE_MEMBER_BATCH,
  ELITE_REGISTRATION_PAGE_SIZE,
  eliteMembers,
  eliteRegistrations,
  eliteResults,
  eliteStandards,
  wsoElite,
} from '../convex/results';
import { fakeDb, handlerOf } from './support/fakeDb';
import { itemAt } from '../convex/lib/json';

function result(date: string, division: string, bw: number, snatch: number, cj: number, extra: Partial<RankedFields> = {}): RankedFields {
  return {
    federation: 'USAW',
    meet: `Meet ${date}`,
    date,
    name: 'Ada',
    age: division,
    body_weight: bw,
    snatch1: snatch,
    snatch2: 0,
    snatch3: 0,
    snatch_best: snatch,
    cj1: cj,
    cj2: 0,
    cj3: 0,
    cj_best: cj,
    total: snatch + cj,
    adaptive: false,
    ...extra,
  };
}

const member = (birthYear: number | null, gender: EliteMember['gender'] = 'Women', name = 'Ada'): EliteMember => ({ name, wso: 'Carolina', gender, birthYear });

const STANDARDS = standardTables([
  { ageCategory: 'Senior', gender: 'Women', weightClass: '63kg', standardA: 200 },
  { ageCategory: 'Senior', gender: 'Women', weightClass: '+86kg', standardA: 240 },
  { ageCategory: 'Senior', gender: 'Women', weightClass: '86kg', standardA: 230 },
  { ageCategory: 'Junior', gender: 'Women', weightClass: '63kg', standardA: 180 },
  { ageCategory: 'Youth', gender: 'Women', weightClass: '63kg', standardA: 150 },
  { ageCategory: 'U15', gender: 'Women', weightClass: '63kg', standardA: 120 },
  { ageCategory: 'Senior', gender: 'Men', weightClass: '88kg', standardA: 320 },
]);

describe('age groups', () => {
  it('splits weightlifting ages into Youth to 17, Junior 18–20, Senior 21–34 and Masters from 35', () => {
    expect([13, 17, 18, 20, 21, 34, 35, 70].map(groupOfAge)).toEqual(['youth', 'youth', 'junior', 'junior', 'senior', 'senior', 'masters', 'masters']);
    expect([0, 4, 101, 17.5].map(groupOfAge)).toEqual([null, null, null, null]);
  });
});

describe('Q-masters', () => {
  it('multiplies Q-points by the 2025 age factor, women and men apart', () => {
    expect(AGE_FACTORS_WOMEN).toHaveLength(61);
    expect(AGE_FACTORS_MEN).toHaveLength(66);
    expect([ageFactor(29, 'Women'), ageFactor(30, 'Women'), ageFactor(45, 'Women'), ageFactor(90, 'Women'), ageFactor(95, 'Women')]).toEqual([1, 1, 1.194, 3.935, 3.935]);
    expect([ageFactor(45, 'Men'), ageFactor(95, 'Men'), ageFactor(99, 'Men')]).toEqual([1.173, 4.863, 4.863]);
    expect(qmasters(150, 70, 'Women', 45)).toBeCloseTo(qpoints(150, 70, 'Women')! * 1.194, 10);
    expect(qmasters(0, 70, 'Women', 45)).toBeNull();
  });
});

describe('A standards', () => {
  it('reads class limits, open classes either way round', () => {
    expect(['63kg', '+86kg', '86+kg', '58.5kg', 'abc'].map(classLimit)).toEqual([
      { limit: 63, open: false },
      { limit: 86, open: true },
      { limit: 86, open: true },
      { limit: 58.5, open: false },
      null,
    ]);
  });

  it('holds a bodyweight to the lightest class it is within, else the open class; Masters to Senior', () => {
    expect(standardFor(STANDARDS, 'senior', 'Women', 62.4)).toEqual({ weightClass: '63kg', standardA: 200 });
    expect(standardFor(STANDARDS, 'senior', 'Women', 70)).toEqual({ weightClass: '86kg', standardA: 230 });
    expect(standardFor(STANDARDS, 'senior', 'Women', 99)).toEqual({ weightClass: '+86kg', standardA: 240 });
    expect(standardFor(STANDARDS, 'masters', 'Women', 62)).toEqual({ weightClass: '63kg', standardA: 200 });
    expect(standardFor(STANDARDS, 'youth', 'Women', 62)).toEqual({ weightClass: '63kg', standardA: 150 });
    expect(standardFor(STANDARDS, 'junior', 'Women', 70)).toBeNull();
    expect(standardFor(STANDARDS, 'junior', 'Men', 70)).toBeNull();
  });
});

describe('members', () => {
  it('belong to the WSO of their latest registration, by meet date, then by write order', () => {
    const reg = (wso: string, meetDate: string, created: number, age = 30, meet = 'Open') => ({ name: 'Ada', wso, gender: 'Women', age, meet, meetDate, created });
    expect(latestRegistration([reg('Carolina', '2025-06-01', 1), reg('Florida', '2026-03-01', 0, 31)])).toEqual({ name: 'Ada', wso: 'Florida', gender: 'Women', birthYear: 1995 });
    expect(latestRegistration([reg('Carolina', '2026-03-01', 2), reg('Florida', '2026-03-01', 1)])?.wso).toBe('Carolina');
    expect(latestRegistration([reg('Carolina', '', 5), reg('Florida', '2020-01-01', 1)])?.wso).toBe('Florida');
    expect(latestRegistration([reg('Carolina', '', 1)])?.birthYear).toBeNull();
    expect(latestRegistration([reg('Carolina', '', 1, 40, '2026 USA Weightlifting National Championships')])?.birthYear).toBe(1986);
    expect(latestRegistration([reg('Carolina', '2025-06-01', 1, 0)])?.birthYear).toBeNull();
  });

  it('take the WSO from the latest registration naming one, and the birth year from the latest giving an age', () => {
    const reg = (wso: string, meetDate: string, age: number) => ({ name: 'Ada', wso, gender: 'Women', age, meet: 'Open', meetDate, created: 0 });
    const member = latestRegistration([reg('Carolina', '2025-06-01', 30), reg('', '2026-03-01', 0)]);
    expect(member).toEqual({ name: 'Ada', wso: 'Carolina', gender: 'Women', birthYear: 1995 });
    expect(latestRegistration([reg('', '2026-03-01', 31)])).toEqual({ name: 'Ada', wso: '', gender: 'Women', birthYear: 1995 });
    expect(latestRegistration([])).toBeNull();
  });

  it('read a registration’s gender', () => {
    expect(['Women', 'female', ' F ', 'Men', 'm', 'X', ''].map(registrationGender)).toEqual(['Women', 'Women', 'Women', 'Men', 'Men', null, null]);
  });
});

describe('scores', () => {
  const at = (row: RankedFields, birthYear = 2000, gender: EliteMember['gender'] = 'Women'): MemberResult => ({ row, member: member(birthYear, gender) });

  it('score % of A against the group’s standard and record which', () => {
    const scored = scoreResult(at(result('2026-04-01', "Open Women's 63kg", 62, 90, 110)), 'senior', 'percentA', STANDARDS);
    expect(scored).toMatchObject({ group: 'senior', age: 26, score: 100, weight_class: '63kg', standard_a: 200, gender: 'Women' });
  });

  it('leave a result out of the other groups’ lists, but not Overall', () => {
    const row = at(result('2026-04-01', "Junior Women's 63kg", 62, 81, 99), 2007);
    expect(scoreResult(row, 'senior', 'percentA', STANDARDS)).toBeNull();
    expect(scoreResult(row, 'junior', 'percentA', STANDARDS)?.score).toBe(100);
    expect(scoreResult(row, 'overall', 'percentA', STANDARDS)?.group).toBe('junior');
  });

  it('give Youth no Q score, and Masters Q-masters under Overall’s Q-points', () => {
    const youth = at(result('2026-04-01', "Youth Women's 63kg", 62, 60, 75), 2010);
    expect(scoreResult(youth, 'overall', 'qpoints', STANDARDS)).toBeNull();
    expect(scoreResult(youth, 'youth', 'sinclair', STANDARDS)?.score).toBe(sinclair(135, 62, 'Women'));
    const master = at(result('2026-04-01', "Women's Masters (45-49) 63kg", 62, 60, 75), 1981);
    expect(scoreResult(master, 'overall', 'qpoints', STANDARDS)?.score).toBe(qmasters(135, 62, 'Women', 45));
    expect(scoreResult(master, 'masters', 'qmasters', STANDARDS)?.score).toBe(qmasters(135, 62, 'Women', 45));
    expect(scoreResult(master, 'masters', 'percentA', STANDARDS)?.score).toBe(67.5);
  });

  it('skip non-USAW results, source errors, missing totals, unknown ages and genders', () => {
    const division = "Open Women's 63kg";
    expect(scoreResult(at(result('2026-04-01', division, 62, 90, 110, { federation: 'USAMW' })), 'senior', 'sinclair', STANDARDS)).toBeNull();
    expect(scoreResult(at(result('2026-04-01', division, 62, 90, 110, { total: 150 })), 'senior', 'sinclair', STANDARDS)).toBeNull();
    expect(scoreResult(at(result('2026-04-01', division, 62, 90, 0, { total: 0 })), 'senior', 'sinclair', STANDARDS)).toBeNull();
    expect(scoreResult({ row: result('2026-04-01', division, 62, 90, 110), member: member(null) }, 'senior', 'sinclair', STANDARDS)).toBeNull();
    expect(scoreResult(at(result('2026-04-01', 'Open 63kg', 62, 90, 110), 2000, null), 'senior', 'sinclair', STANDARDS)).toBeNull();
    expect(scoreResult(at(result('2026-04-01', 'Open 63kg', 62, 90, 110), 2000, 'Women'), 'senior', 'sinclair', STANDARDS)?.gender).toBe('Women');
    expect(scoreResult(at(result('2026-04-01', division, 62, 90, 110, { adaptive: true })), 'senior', 'percentA', STANDARDS)?.score).toBe(100);
  });
});

describe('a list', () => {
  const methods = checkEliteArgs({ wso: 'Carolina', from: '2026-01-01', to: '2026-12-31' }).methods;
  const entry = (memberKey: string, name: string, row: RankedFields, birthYear = 2000, gender: EliteMember['gender'] = 'Women') => ({
    memberKey,
    row,
    member: member(birthYear, gender, name),
  });

  it('holds each member once by their best, best first, men and women apart, ties to the earlier result', () => {
    const answer = rankAll(
      [
        entry('1', 'Ada', result('2026-01-01', "Open Women's 63kg", 62, 80, 100)),
        entry('1', 'Ada', result('2026-05-01', "Open Women's 63kg", 62, 90, 110)),
        entry('2', 'Bea', result('2026-03-01', "Open Women's 63kg", 62, 90, 110)),
        entry('3', 'Cy', result('2026-02-01', "Open Women's 63kg", 62, 85, 105)),
        entry('4', 'Bo', result('2026-02-01', "Open Men's 88kg", 87, 140, 180), 2000, 'Men'),
      ],
      methods,
      STANDARDS,
    ).lists.senior;
    expect(answer.method).toBe('percentA');
    expect(answer.women.map((row) => [row.name, row.date, row.score])).toEqual([
      ['Bea', '2026-03-01', 100],
      ['Ada', '2026-05-01', 100],
      ['Cy', '2026-02-01', 95],
    ]);
    expect(answer.men.map((row) => [row.name, row.score])).toEqual([['Bo', 100]]);
  });

  it('keeps at most the list size per gender', () => {
    const many = Array.from({ length: 25 }, (_, i) => entry(String(i), `Lifter ${i}`, result('2026-01-01', "Open Women's 63kg", 62, 60 + i, 80)));
    const answer = rankAll(many, { ...methods, senior: 'sinclair' }, STANDARDS).lists.senior;
    expect(answer.women).toHaveLength(20);
    expect(itemAt(answer.women, 0).name).toBe('Lifter 24');
  });
});

describe('every ranking', () => {
  it('ranks each list by every method it offers, and by the asked one as its list', () => {
    const results = [{ memberKey: '1', row: result('2026-01-01', "Open Women's 63kg", 62, 90, 110), member: member(2000) }];
    const { lists, rankings } = rankAll(results, { overall: 'sinclair', youth: 'percentA', junior: 'percentA', senior: 'qpoints', masters: 'qmasters' }, STANDARDS);
    expect(Object.keys(rankings.overall)).toEqual(['percentA', 'sinclair', 'qpoints']);
    expect(Object.keys(rankings.masters)).toEqual(['qmasters', 'percentA', 'sinclair']);
    expect(itemAt(rankings.senior.percentA?.women ?? [], 0).score).toBe(100);
    expect(lists.senior.method).toBe('qpoints');
    expect(lists.senior.women).toEqual(rankings.senior.qpoints?.women);
    expect(itemAt(lists.overall.women, 0).score).toBe(sinclair(200, 62, 'Women'));
  });

  it('keys standards by their normalized gender', () => {
    const tables = standardTables([{ ageCategory: 'Senior', gender: 'female', weightClass: '63kg', standardA: 200 }]);
    expect(standardFor(tables, 'senior', 'Women', 62)).toEqual({ weightClass: '63kg', standardA: 200 });
  });
});

describe('the arguments', () => {
  const base = { wso: ' Carolina ', from: '2025-01-01', to: '2025-12-31' };

  it('default each list’s method: % of A, and Q-masters for Masters', () => {
    expect(checkEliteArgs(base)).toEqual({
      wso: 'Carolina',
      from: '2025-01-01',
      to: '2025-12-31',
      methods: { overall: 'percentA', youth: 'percentA', junior: 'percentA', senior: 'percentA', masters: 'qmasters' },
    });
    expect(checkEliteArgs({ ...base, methods: { masters: 'sinclair', overall: 'qpoints' } }).methods).toMatchObject({ masters: 'sinclair', overall: 'qpoints' });
  });

  it('refuse a blank WSO, a bad range, and a method a list does not offer', () => {
    const status = (args: Parameters<typeof checkEliteArgs>[0]) => {
      try {
        checkEliteArgs(args);
        return 'ok';
      } catch (error) {
        return error instanceof ConvexError ? (error.data as { status: number; error: string }).error : error;
      }
    };
    expect(status({ ...base, wso: ' ' })).toBe('wso is required');
    expect(status({ ...base, from: '2025-13-01' })).toMatch(/from must be/);
    expect(status({ ...base, to: '2024-12-31' })).toMatch(/not be before/);
    expect(status({ ...base, to: '2030-01-01' })).toMatch(/at most 5 years/);
    expect(status({ ...base, methods: { youth: 'qpoints' } })).toBe('youth can be scored by percentA, sinclair, not "qpoints"');
    expect(status({ ...base, methods: { senior: 'qmasters' } })).toMatch(/senior can be scored by/);
  });
});

describe('results:wsoElite', () => {
  const NOW = Date.UTC(2026, 9, 13);
  const PASSES = [{ current: 'today', previous: null, rotatedAt: NOW }];
  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    setPremiumModeForTests(null);
    log.mockRestore();
  });

  const registration = (memberId: string, name: string, wso: string, meet: string, age: number, gender = 'Women') => ({
    memberId,
    name,
    age,
    club: 'Club',
    wso,
    gender,
    weightClass: '63',
    entryTotal: 0,
    meet,
    adaptive: false,
  });
  const meet = (name: string, startDate: string) => ({
    name,
    venueName: '',
    venueStreet: '',
    venueCity: '',
    venueState: '',
    venueZip: '',
    timeZone: 'America/New_York',
    startDate,
    endDate: startDate,
    status: 'completed',
    updatedAt: 0,
  });
  const stored = (name: string, date: string, division: string, bw: number, snatch: number, cj: number, federation = 'USAW') => ({
    eventId: 'e1',
    meet: `Meet ${date}`,
    date,
    name,
    nameKey: name.toLowerCase(),
    age: division,
    bodyWeight: bw,
    snatch1: snatch,
    snatchBest: snatch,
    cj1: cj,
    cjBest: cj,
    total: snatch + cj,
    adaptive: false,
    federation,
  });

  function actionCtx(more: Record<string, Record<string, unknown>[]> = {}) {
    const seed: Record<string, Record<string, unknown>[]> = {
      access_passes: PASSES,
      meets: [meet('Nationals 2025', '2025-06-01'), meet('Open 2026', '2026-02-01')],
      athletes: [
        registration('1', 'Ada', 'Carolina', 'Nationals 2025', 25),
        registration('2', 'Bea', 'Carolina', 'Nationals 2025', 46),
        registration('3', 'Cy', 'Carolina', 'Nationals 2025', 30),
        registration('3', 'Cy', 'Florida', 'Open 2026', 31),
        registration('4', 'Bo', 'Carolina', 'Nationals 2025', 19, 'Men'),
      ],
      standards: [
        { ageCategory: 'Senior', gender: 'Women', weightClass: '63kg', standardA: 200, standardB: 180 },
        { ageCategory: 'Junior', gender: 'Men', weightClass: '88kg', standardA: 300, standardB: 280 },
      ],
      lifting_results: [
        stored('Ada', '2025-03-01', "Open Women's 63kg", 62, 90, 110),
        stored('Ada', '2025-09-01', "Open Women's 63kg", 62, 80, 100),
        stored('Ada', '2024-12-31', "Open Women's 63kg", 62, 100, 130),
        stored('Bea', '2025-04-01', "Women's Masters (45-49) 63kg", 62, 60, 80),
        stored('Bea', '2025-05-01', "Women's Masters (45-49) 63kg", 62, 99, 99, 'USAMW'),
        stored('Cy', '2025-04-01', "Open Women's 63kg", 62, 100, 120),
        stored('Bo', '2025-04-01', "Junior Men's 88kg", 87, 130, 170),
      ],
    };
    for (const [table, rows] of Object.entries(more)) seed[table] = [...(seed[table] ?? []), ...rows];
    const { db } = fakeDb(seed);
    const handlers: Record<string, unknown> = {
      'accessPass:passes': passes,
      'results:eliteRegistrations': eliteRegistrations,
      'results:eliteMembers': eliteMembers,
      'results:eliteResults': eliteResults,
      'results:eliteStandards': eliteStandards,
    };
    const runQuery = jest.fn(async (ref: unknown, args: unknown) => handlerOf(handlers[getFunctionName(ref as never)])({ db }, args));
    return { runQuery };
  }

  const run = (ctx: unknown, args: Record<string, unknown>) =>
    handlerOf<Record<string, unknown>, EliteAnswer>(wsoElite)(ctx, { wso: 'Carolina', from: '2025-01-01', to: '2025-12-31', pass: 'today', ...args });

  it('ranks the members whose latest registration is the WSO, each list by its method', async () => {
    const answer = await run(actionCtx(), {});
    expect(answer.members).toBe(3);
    expect(answer.lists.overall.method).toBe('percentA');
    expect(answer.lists.overall.women.map((row) => [row.name, row.score])).toEqual([
      ['Ada', 100],
      ['Bea', 70],
    ]);
    expect(answer.lists.overall.men.map((row) => [row.name, row.score])).toEqual([['Bo', 100]]);
    expect(answer.lists.senior.women.map((row) => row.name)).toEqual(['Ada']);
    expect(answer.lists.junior.men.map((row) => row.name)).toEqual(['Bo']);
    expect(answer.lists.masters.method).toBe('qmasters');
    expect(answer.lists.masters.women).toEqual([expect.objectContaining({ name: 'Bea', age: 46, score: qmasters(140, 62, 'Women', 46) })]);
    expect(answer.lists.youth).toEqual({ method: 'percentA', men: [], women: [] });
  });

  it('scores a member by their name’s results while no lifter holds any of them, and not once a namesake lifter does or two members share the name', async () => {
    const womenOf = async (more: Record<string, Record<string, unknown>[]>) =>
      (await run(actionCtx(more), {})).lists.overall.women.map((row) => row.name);
    const adaIsL1 = { lifter_memberships: [{ membership: '1', athleteId: 'L1' }], lifter_names: [{ nameKey: 'ada', athleteId: 'L1' }] };
    expect(await womenOf(adaIsL1)).toEqual(['Ada', 'Bea']);
    const adasResultIsL2s = { lifting_results: [{ ...stored('Ada', '2025-06-01', "Open Women's 63kg", 62, 90, 110), lifterId: 'L2' }] };
    expect(await womenOf({ ...adaIsL1, lifter_names: [{ nameKey: 'robin goad', athleteId: 'L1' }], ...adasResultIsL2s })).toEqual(['Ada', 'Bea']);
    expect(
      await womenOf({ ...adaIsL1, lifting_results: [{ ...stored('Ada', '2023-06-01', "Open Women's 63kg", 62, 70, 90), lifterId: 'L2' }] }),
    ).toEqual(['Bea']);
    expect(
      await womenOf({
        lifter_memberships: [
          { membership: '1', athleteId: 'L1' },
          { membership: '5', athleteId: 'L5' },
        ],
        lifter_names: ['L1', 'L5'].map((athleteId) => ({ nameKey: 'ada', athleteId })),
        athletes: [registration('5', 'Ada', 'Carolina', 'Nationals 2025', 25)],
      }),
    ).toEqual(['Bea']);
  });

  it('lists a lifter once who is registered under their membership number and under a lot number', async () => {
    const answerFor = (lotName: string, lotAge: number) =>
      run(
        actionCtx({
          athletes: [registration('1166', lotName, 'Carolina', 'Nationals 2025', lotAge)],
          lifter_memberships: [{ membership: '1', athleteId: 'L1' }],
          lifter_names: [{ nameKey: 'ada', athleteId: 'L1' }],
          lifting_results: [
            { ...stored('Ada', '2025-06-01', "Open Women's 63kg", 62, 95, 115), lifterId: 'L1' },
            { ...stored('Ada', '2023-06-01', "Open Women's 63kg", 62, 70, 90), lifterId: 'L2' },
          ],
        }),
        {},
      );
    const once = await answerFor('Ada', 25);
    expect(once.lists.overall.women.map((row) => [row.name, row.total])).toEqual([
      ['Ada', 210],
      ['Bea', 140],
    ]);
    const namesake = await answerFor('Ada', 50);
    expect(namesake.lists.overall.women.map((row) => [row.name, row.total])).toEqual([
      ['Ada', 210],
      ['Ada', 200],
      ['Bea', 140],
    ]);
  });

  it('keeps two people apart who had one lot number at two meets, each with their own WSO', async () => {
    const more = {
      athletes: [registration('365', 'Dee', 'Carolina', 'Nationals 2025', 25), registration('365', 'Eve', 'Florida', 'Open 2026', 40)],
      lifting_results: [stored('Dee', '2025-04-01', "Open Women's 63kg", 62, 50, 70), stored('Eve', '2025-04-01', "Open Women's 63kg", 62, 85, 105)],
    };
    const womenOf = async (wso: string) => (await run(actionCtx(more), { wso })).lists.overall.women.map((row) => row.name);
    expect(await womenOf('Carolina')).toEqual(['Ada', 'Bea', 'Dee']);
    expect(await womenOf('Florida')).toEqual(['Cy', 'Eve']);
  });

  it('never gives a lifter the WSO of a stranger who had their lot number', async () => {
    const more = {
      athletes: [registration('365', 'Dee', 'Carolina', 'Nationals 2025', 25), registration('365', 'Eve', '', 'Open 2026', 40)],
      lifting_results: [stored('Eve', '2025-04-01', "Open Women's 63kg", 62, 85, 105)],
    };
    expect((await run(actionCtx(more), {})).lists.overall.women.map((row) => row.name)).toEqual(['Ada', 'Bea']);
  });

  it('ranks and counts a lifter once who had two lot numbers', async () => {
    const more = {
      athletes: [registration('365', 'Dee', 'Carolina', 'Nationals 2025', 25), registration('3152', 'Dee', 'Carolina', 'Open 2026', 26)],
      lifting_results: [stored('Dee', '2025-04-01', "Open Women's 63kg", 62, 50, 70)],
    };
    const answer = await run(actionCtx(more), {});
    expect(answer.members).toBe(4);
    expect(answer.lists.overall.women.map((row) => row.name)).toEqual(['Ada', 'Bea', 'Dee']);
  });

  it('keeps one person’s registrations together under their membership number when their name changes', () => {
    const at = (name: string) => ({ name, wso: 'Carolina', gender: 'Women', age: 25, meet: 'Open 2026', meetDate: '2026-02-01', created: 1 });
    const [maiden, married, stranger] = [at('Keighly Farr'), at('Keighly Sheridan'), at('Layla Pratt')];
    const holder = { athleteId: 'L1', nameKeys: ['keighly farr', 'keighly sheridan'] };
    const peopleOf = (memberId: string, by: typeof holder | null) => peopleOfNumber(memberId, [maiden, stranger, married], by).map(({ lifter, registrations }) => [lifter, registrations]);
    expect(peopleOf('1082917', null)).toEqual([[null, [maiden, married]], [null, [stranger]]]);
    expect(peopleOf('365', holder)).toEqual([['L1', [maiden, married]], [null, [stranger]]]);
    expect(peopleOf('365', null)).toEqual([[null, [maiden]], [null, [stranger]], [null, [married]]]);
  });

  it('groups a number’s registrations the same way in any order, by its holder’s stored names', () => {
    const at = (name: string) => ({ name, wso: 'Carolina', gender: 'Women', age: 25, meet: 'Open 2026', meetDate: '2026-02-01', created: 1 });
    const [renamed, stranger] = [at('Kay Sheridan'), at('Tom Sheridan')];
    const holder = { athleteId: 'L1', nameKeys: ['kay farr'] };
    for (const rows of [[renamed, stranger], [stranger, renamed]]) {
      expect(peopleOfNumber('1082917', rows, holder)).toEqual([{ lifter: 'L1', registrations: [renamed] }, { lifter: null, registrations: [stranger] }]);
    }
  });

  it('keeps one of two membership numbers of one lifter', () => {
    const member = { name: 'Ada', wso: 'Carolina', gender: 'Women' as const, birthYear: 2000 };
    const [first, second] = [{ memberKey: '1000001', member, lifter: 'L1' }, { memberKey: '1000002', member, lifter: 'L1' }];
    expect(withoutLotNumberRepeats([first, second], 'L1')).toEqual([first]);
  });

  it('ranks a lifter once whose short membership number carries both their names', async () => {
    const more = {
      athletes: [registration('12345', 'Kay Farr', 'Carolina', 'Nationals 2025', 25), registration('12345', 'Kay Sheridan', 'Carolina', 'Open 2026', 26)],
      lifter_memberships: [{ membership: '12345', athleteId: 'L9' }],
      lifter_names: [{ nameKey: 'kay farr', athleteId: 'L9' }, { nameKey: 'kay sheridan', athleteId: 'L9' }],
      lifting_results: [
        { ...stored('Kay Farr', '2025-04-01', "Open Women's 63kg", 62, 60, 85), lifterId: 'L9' },
        { ...stored('Kay Sheridan', '2025-08-01', "Open Women's 63kg", 62, 65, 90), lifterId: 'L9' },
      ],
    };
    const answer = await run(actionCtx(more), {});
    expect(answer.members).toBe(4);
    expect(answer.lists.overall.women.map((row) => row.name)).toEqual(['Ada', 'Kay Sheridan', 'Bea']);
  });

  it('joins lot-number namesakes only with one it kept', () => {
    const bornIn = (birthYear: number) => ({ memberKey: String(birthYear), member: { name: 'Ada', wso: 'Carolina', gender: 'Women' as const, birthYear }, lifter: null });
    expect(withoutLotNumberRepeats([bornIn(2000), bornIn(2001), bornIn(2002)], null)).toEqual([bornIn(2000), bornIn(2002)]);
  });

  it('keeps a lot-number member when the results of the name are a different lifter’s than the linked member’s', () => {
    const member = { name: 'Ada', wso: 'Carolina', gender: 'Women' as const, birthYear: 2000 };
    const [linked, lot] = [{ memberKey: '1000001', member, lifter: 'L1' }, { memberKey: '1166', member, lifter: null }];
    expect(withoutLotNumberRepeats([linked, lot], 'L2')).toEqual([linked, lot]);
    expect(withoutLotNumberRepeats([linked, lot], 'L1')).toEqual([linked]);
    expect(withoutLotNumberRepeats([linked, lot], null)).toEqual([linked]);
  });

  it('scores each list by the method asked for', async () => {
    const answer = await run(actionCtx(), { methods: { masters: 'percentA', overall: 'sinclair' } });
    expect(itemAt(answer.lists.masters.women, 0).score).toBe(70);
    expect(itemAt(answer.lists.overall.women, 0).score).toBe(sinclair(200, 62, 'Women'));
  });

  it('refuses a read without a current pass before reading anything else, and an unknown WSO', async () => {
    const ctx = actionCtx();
    const status = async (promise: Promise<unknown>) => {
      try {
        await promise;
        return 'ok';
      } catch (error) {
        if (error instanceof ConvexError) return (error.data as { status: number }).status;
        throw error;
      }
    };
    expect(await status(run(ctx, { pass: undefined }))).toBe(401);
    expect(ctx.runQuery.mock.calls.map(([ref]) => getFunctionName(ref as never))).toEqual(['accessPass:passes']);
    expect(await status(run(ctx, { wso: 'Nowhere' }))).toBe(404);
  });
});

describe('results:wsoElite at scale', () => {
  const NOW = Date.UTC(2026, 9, 13);
  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  it('reads every page of registrations and every batch of members and histories', async () => {
    const MEMBERS = ELITE_MEMBER_BATCH + 30;
    const PER_MEMBER = Math.ceil((ELITE_REGISTRATION_PAGE_SIZE + 1) / MEMBERS);
    const athletes = [];
    for (let m = 0; m < MEMBERS; m++) {
      for (let r = 0; r < PER_MEMBER; r++) {
        athletes.push({ memberId: String(m), name: `Lifter ${m}`, age: 25, club: 'Club', wso: 'Carolina', gender: 'Women', weightClass: '63', entryTotal: 0, meet: 'Open 2025', adaptive: false });
      }
    }
    expect(athletes.length).toBeGreaterThan(ELITE_REGISTRATION_PAGE_SIZE);
    expect(MEMBERS).toBeGreaterThan(ELITE_HISTORY_BATCH * 2);
    const lifting_results = Array.from({ length: MEMBERS }, (_, m) => ({
      eventId: 'e1',
      meet: 'Open 2025',
      date: '2025-06-01',
      name: `Lifter ${m}`,
      nameKey: `lifter ${m}`,
      age: "Open Women's 63kg",
      bodyWeight: 62,
      snatch1: 50 + m,
      snatchBest: 50 + m,
      cj1: 60,
      cjBest: 60,
      total: 110 + m,
      adaptive: false,
      federation: 'USAW',
    }));
    const { db } = fakeDb({
      access_passes: [{ current: 'today', previous: null, rotatedAt: NOW }],
      meets: [{ name: 'Open 2025', venueName: '', venueStreet: '', venueCity: '', venueState: '', venueZip: '', timeZone: 'America/New_York', startDate: '2025-06-01', endDate: '2025-06-01', status: 'completed', updatedAt: 0 }],
      athletes,
      standards: [{ ageCategory: 'Senior', gender: 'Women', weightClass: '63kg', standardA: 200, standardB: 180 }],
      lifting_results,
    });
    const handlers: Record<string, unknown> = {
      'accessPass:passes': passes,
      'results:eliteRegistrations': eliteRegistrations,
      'results:eliteMembers': eliteMembers,
      'results:eliteResults': eliteResults,
      'results:eliteStandards': eliteStandards,
    };
    const runQuery = jest.fn(async (ref: unknown, args: unknown) => handlerOf(handlers[getFunctionName(ref as never)])({ db }, args));
    const answer = await handlerOf<Record<string, unknown>, EliteAnswer>(wsoElite)({ runQuery }, { wso: 'Carolina', from: '2025-01-01', to: '2025-12-31', pass: 'today' });

    const calls = (name: string) => runQuery.mock.calls.filter(([ref]) => getFunctionName(ref as never) === name);
    expect(calls('results:eliteRegistrations').length).toBe(2);
    expect(calls('results:eliteMembers').map(([, args]) => (args as { memberIds: string[] }).memberIds.length)).toEqual([ELITE_MEMBER_BATCH, MEMBERS - ELITE_MEMBER_BATCH]);
    expect(calls('results:eliteResults').length).toBe(Math.ceil(MEMBERS / ELITE_HISTORY_BATCH));
    expect(answer.members).toBe(MEMBERS);
    expect(answer.lists.senior.women).toHaveLength(20);
    expect(itemAt(answer.lists.senior.women, 0).name).toBe(`Lifter ${MEMBERS - 1}`);
  });
});
