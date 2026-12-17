import { getFunctionName } from 'convex/server';
import { fakeMutationCtx, handlerOf } from './fakeDb';
import {
  backfillNameKeys,
  cleanupRosterRows,
  dedupeLiftingResults,
  dedupeSavedSessions,
  deleteUnmaintainedWsoRecords,
  duplicateMeetNames,
  normalizeAthleteGenders,
  normalizeReferenceCasing,
  redateEventResults,
} from '../convex/migrations';
import { eventDateOutliers, resultDateOutliers, resultDatePage, resultDateProblems, suspectResultDates } from '../convex/resultDateChecks';
import { itemAt } from '../convex/lib/json';
import { clusterByDate, isNearMeetDate, isUnreadableResultDate, spansSeveralMeets } from '../convex/lib/resultDates';

type Row = Record<string, unknown>;
type Paged = { cursor?: string | null; [key: string]: unknown };

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

async function runPaged(name: string, handler: (ctx: unknown, args: Paged) => Promise<unknown>, store: ReturnType<typeof fakeMutationCtx>) {
  let args: Paged = {};
  for (let calls = 1; ; calls++) {
    const before = store.scheduled.length;
    await handler(store.ctx, args);
    const next = store.scheduled.slice(before).find((s) => s.name === name);
    if (!next) return calls;
    args = next.args as Paged;
  }
}

const result = (name: string, eventId: string, extra: Row = {}): Row => ({
  eventId,
  meet: `Meet ${eventId}`,
  date: '2026-09-01',
  name,
  nameKey: name.toLowerCase(),
  adaptive: false,
  federation: 'USAW',
  ...extra,
});

describe('backfillNameKeys (#166)', () => {
  it('rekeys rows folded before NFC, then starts the full rebuild', async () => {
    const store = fakeMutationCtx({
      lifting_results: [result('Jose\u0301 Pe', '1', { nameKey: 'jose\u0301 pe' }), result('Ann Lee', '1', { nameKey: 'ann lee' }), result('Bo Kim', '2', { nameKey: undefined })],
    });
    await handlerOf<Paged, void>(backfillNameKeys)(store.ctx, {});
    expect(store.rows('lifting_results').map((r) => r.nameKey)).toEqual(['jos\u00e9 pe', 'ann lee', 'bo kim']);
    expect(store.scheduled.map((s) => s.name)).toEqual(['views:rebuildAll']);
  });
});

describe('dedupeLiftingResults (#132, #369)', () => {
  it('keeps the newest row of each identity across pages, events read once, and rewrites histories', async () => {
    const seed: Row[] = [];
    for (let i = 0; i < 600; i++) seed.push(result(`Athlete ${i}`, `e${String(i).padStart(3, '0')}`));
    seed.push(result('John Smith', 'e498a', { total: 220 }), result('JOHN  SMITH', 'e498a', { total: 220 }), result('john smith', 'e498a', { total: 220 }));
    seed.push(result('Ann Lee', 'x2', { age: 'Open' }), result('Ann Lee', 'x2', { age: 'Masters 35' }));
    const store = fakeMutationCtx({ lifting_results: seed });
    const calls = await runPaged('migrations:dedupeLiftingResults', handlerOf<Paged, void>(dedupeLiftingResults), store);
    expect(calls).toBe(2);
    const remaining = store.rows('lifting_results');
    expect(remaining).toHaveLength(605 - 2);
    expect(remaining.filter((r) => r.eventId === 'e498a')).toEqual([expect.objectContaining({ name: 'john smith', total: 220 })]);
    expect(remaining.filter((r) => r.eventId === 'x2')).toHaveLength(2);
    expect(JSON.parse(store.rows('athlete_history').find((h) => h.nameKey === 'john smith')!.json as string)).toHaveLength(1);
    const before = store.rows('lifting_results').length;
    await runPaged('migrations:dedupeLiftingResults', handlerOf<Paged, void>(dedupeLiftingResults), store);
    expect(store.rows('lifting_results')).toHaveLength(before);
  });

  it("never deletes another edition's result under a reused event id, or a copy whose values differ", async () => {
    const lifts = { bodyWeight: 80.4, snatchBest: 120, cjBest: 155, total: 275 };
    const store = fakeMutationCtx({
      lifting_results: [
        result('Brandon Victorian', '4598', { meet: 'Dallas', date: '2020-10-31', legacyId: 108136, ...lifts }),
        result('Brandon Victorian', '4598', { meet: 'Dallas', date: '2020-10-31', ...lifts }),
        result('Brandon Victorian', '4598', { meet: 'Dallas', date: '2021-10-24', bodyWeight: 80.9, total: 310 }),
        result('Antonio Quinones', '4600', { total: 153 }),
        result('Antonio Quinones', '4600', { total: 160 }),
        result('Matthew Tung', '7000', { date: '2026-05-16', ...lifts }),
        result('Matthew Tung', '7000', { date: '2026-05-17', ...lifts }),
      ],
    });
    await runPaged('migrations:dedupeLiftingResults', handlerOf<Paged, void>(dedupeLiftingResults), store);
    const remaining = store.rows('lifting_results');
    expect(remaining.filter((r) => r.eventId === '4598').map((r) => [r.date, r.total, r.legacyId])).toEqual([
      ['2020-10-31', 275, 108136],
      ['2021-10-24', 310, undefined],
    ]);
    expect(remaining.filter((r) => r.eventId === '4600').map((r) => r.total)).toEqual([153, 160]);
    expect(remaining.filter((r) => r.eventId === '7000').map((r) => r.date)).toEqual(['2026-05-17']);
    const logged = jest.mocked(console.log).mock.calls.map(([line]) => String(line));
    const left = logged.filter((line) => line.startsWith('dedupeLiftingResults: left'));
    expect(left).toHaveLength(1);
    expect(itemAt(left, 0).split('\n').slice(1)).toEqual([expect.stringContaining('event 4598 "Dallas" "Brandon Victorian"'), expect.stringContaining('event 4600')]);
    expect(logged.at(-1)).toContain('2 duplicate rows deleted, 2 identities left');
  });

  it('deletes nothing on a dry run across pages, and counts what it would', async () => {
    const seed: Row[] = [];
    for (let i = 0; i < 600; i++) seed.push(result(`Athlete ${i}`, `e${String(i).padStart(3, '0')}`));
    seed.push(result('JOHN  SMITH', 'e001'), result('John Smith', 'e001'), result('John Smith', 'e550'), result('john smith', 'e550'));
    const store = fakeMutationCtx({ lifting_results: seed });
    const handler = handlerOf<Paged, void>(dedupeLiftingResults);
    let args: Paged = { dryRun: true };
    for (;;) {
      const before = store.scheduled.length;
      await handler(store.ctx, args);
      const next = store.scheduled.slice(before).find((s) => s.name === 'migrations:dedupeLiftingResults');
      if (!next) break;
      expect(next.args).toMatchObject({ dryRun: true });
      args = next.args as Paged;
    }
    expect(store.rows('lifting_results')).toHaveLength(604);
    expect(jest.mocked(console.log).mock.calls.at(-1)?.[0]).toContain('done (dry run), 2 duplicate rows to delete');
  });

  it('deletes a heavily duplicated event over several mutations, the same page again each time', async () => {
    const seed: Row[] = [];
    for (let i = 0; i < 450; i++) seed.push(result(`Athlete ${i}`, 'big'), result(`ATHLETE  ${i}`, 'big'));
    const store = fakeMutationCtx({ lifting_results: seed });
    const removed: number[] = [];
    const handler = handlerOf<Paged, void>(dedupeLiftingResults);
    const counting = async (ctx: unknown, args: Paged) => {
      const before = store.rows('lifting_results').length;
      await handler(ctx, args);
      removed.push(before - store.rows('lifting_results').length);
    };
    expect(await runPaged('migrations:dedupeLiftingResults', counting, store)).toBe(3);
    expect(removed).toEqual([200, 200, 50]);
    expect(store.rows('lifting_results')).toHaveLength(450);
  });
});

describe('gender migrations (#165)', () => {
  it('rewrites athletes a page at a time, leaving hints for their meets', async () => {
    const athletes = Array.from({ length: 700 }, (_, i) => ({
      memberId: String(i),
      name: `A${i}`,
      age: 30,
      club: 'C',
      gender: i % 2 ? 'Male' : 'Women',
      weightClass: '64',
      entryTotal: 100,
      meet: i < 350 ? 'Meet A' : 'Meet B',
      adaptive: false,
    }));
    const store = fakeMutationCtx({ athletes });
    expect(await runPaged('migrations:normalizeAthleteGenders', handlerOf<Paged, void>(normalizeAthleteGenders), store)).toBe(2);
    expect(new Set(store.rows('athletes').map((a) => a.gender))).toEqual(new Set(['Men', 'Women']));
    expect(store.rows('view_hints').map((h) => `${h.kind}:${h.key}`).sort()).toEqual(['meet:Meet A', 'meet:Meet B', 'table:athletes']);
  });

  it('rewrites a reference table, keeping the newest row where spellings collide', async () => {
    const store = fakeMutationCtx({
      standards: [
        { ageCategory: 'Senior', gender: 'Male', weightClass: '89', standardA: 290, standardB: 270 },
        { ageCategory: 'Senior', gender: 'Men', weightClass: '89', standardA: 300, standardB: 280 },
        { ageCategory: 'Senior', gender: 'Female', weightClass: '64', standardA: 200, standardB: 190 },
      ],
    });
    expect(await handlerOf<{ table: string }, unknown>(normalizeReferenceCasing)(store.ctx, { table: 'standards' })).toEqual({ rows: 3, patched: 1, deleted: 1 });
    expect(store.rows('standards')).toEqual([
      { ageCategory: 'Senior', gender: 'Men', weightClass: '89', standardA: 300, standardB: 280 },
      { ageCategory: 'Senior', gender: 'Women', weightClass: '64', standardA: 200, standardB: 190 },
    ]);
  });
});

describe('duplicateMeetNames (#159)', () => {
  it('lists the names more than one meet holds, oldest first', async () => {
    const meet = (name: string, federation: string) => ({ name, federation, startDate: '2026-01-01', endDate: '2026-01-02', status: 'completed' });
    const store = fakeMutationCtx({ meets: [meet('Open', 'USAW'), meet('Solo', 'USAW'), meet('Open', 'USAMW')] });
    expect(await handlerOf<Record<string, never>, unknown>(duplicateMeetNames)(store.ctx, {})).toEqual([
      {
        name: 'Open',
        meets: [
          expect.objectContaining({ federation: 'USAW' }),
          expect.objectContaining({ federation: 'USAMW' }),
        ],
      },
    ]);
  });
});

describe('dedupeSavedSessions (#319)', () => {
  const saved = (userId: string, sessionId: string, updatedAt: number, notes: string): Row => ({
    userId,
    sessionId,
    meet: 'Spring Open',
    sessionNumber: 1,
    platform: 'Red',
    athleteNames: [],
    notes,
    updatedAt,
  });

  it("keeps each user's newest row of a session across pages and is idempotent", async () => {
    const seed: Row[] = [];
    for (let i = 0; i < 600; i++) seed.push(saved('u1', `s${String(i).padStart(4, '0')}`, 1, 'single'));
    seed.push(saved('u1', 's0499', 5, 'newer'), saved('u1', 's0499', 2, 'older'));
    seed.push(saved('u2', 's0001', 1, 'other user'));
    const store = fakeMutationCtx({ saved_sessions: seed });
    const run = () => runPaged('migrations:dedupeSavedSessions', handlerOf<Paged, void>(dedupeSavedSessions), store);

    await run();
    const rows = store.rows('saved_sessions');
    expect(rows).toHaveLength(601);
    expect(rows.filter((r) => r.sessionId === 's0499').map((r) => r.notes)).toEqual(['newer']);
    expect(rows.filter((r) => r.userId === 'u2')).toHaveLength(1);

    await run();
    expect(store.rows('saved_sessions')).toHaveLength(601);
  });

  it('deletes nothing on a dry run', async () => {
    const store = fakeMutationCtx({ saved_sessions: [saved('u1', 'a', 1, 'x'), saved('u1', 'a', 2, 'y')] });
    await runPaged('migrations:dedupeSavedSessions', handlerOf<Paged, void>(dedupeSavedSessions), store);
    expect(store.rows('saved_sessions')).toHaveLength(1);
    const dry = fakeMutationCtx({ saved_sessions: [saved('u1', 'a', 1, 'x'), saved('u1', 'a', 2, 'y')] });
    await handlerOf<Paged, void>(dedupeSavedSessions)(dry.ctx, { dryRun: true });
    expect(dry.rows('saved_sessions')).toHaveLength(2);
  });

  it('counts a duplicate group split across two pages once on a dry run', async () => {
    const seed: Row[] = [];
    for (let i = 0; i < 499; i++) seed.push(saved('u1', `a${String(i).padStart(4, '0')}`, 1, 'single'));
    seed.push(saved('u1', 'b', 1, 'older'), saved('u1', 'b', 2, 'newer'));
    const store = fakeMutationCtx({ saved_sessions: seed });
    const handler = handlerOf<Paged, void>(dedupeSavedSessions);
    let args: Paged = { dryRun: true };
    for (;;) {
      const before = store.scheduled.length;
      await handler(store.ctx, args);
      const next = store.scheduled.slice(before).find((s) => s.name === 'migrations:dedupeSavedSessions');
      if (!next) break;
      args = next.args as Paged;
    }
    expect(store.rows('saved_sessions')).toHaveLength(501);
    const logged = (console.log as jest.Mock).mock.calls.map(([line]) => String(line));
    expect(logged.at(-1)).toContain('1 duplicate rows to delete');
  });
});

describe('cleanupRosterRows (#384, #386)', () => {
  const entrant = (name: string, memberId: string, meet: string, extra: Row = {}): Row => ({
    memberId,
    name,
    age: 30,
    club: 'Club',
    gender: 'Women',
    weightClass: '69',
    entryTotal: 150,
    meet,
    adaptive: false,
    ...extra,
  });
  const seed = () => ({
    meets: [{ name: 'Nationals' }, { name: 'Finals' }, { name: 'Iowa WSO' }],
    athletes: [
      entrant('Aarynn Crawley', '4225', 'Nationals', { sessionNumber: 36, sessionPlatform: 'White' }),
      entrant('AARYNN  CRAWLEY', '1078562', 'Nationals'),
      entrant('Scratched Sam', '1000001', 'Nationals'),
      entrant('Kimberly Wiese', '140203020', 'Finals'),
      entrant('Kimberly Wiese', '1027360', 'Finals', { weightClass: '77' }),
      entrant('Lone Oneoff', '140203021', 'Finals'),
      entrant('John Smith', '111', 'Nationals', { gender: 'Men', weightClass: '89', sessionNumber: 2, sessionPlatform: 'Red' }),
      entrant('John Smith', '222', 'Nationals', { gender: 'Men', weightClass: '61' }),
      entrant('Alex Lee', '123456789', 'Finals', { age: 18 }),
      entrant('Alex Lee', '7654321', 'Finals', { age: 35 }),
      entrant('Pat Real', '234567891', 'Finals'),
      entrant('Pat Real', '1000009', 'Finals'),
      entrant('Pat Real', '234567891', 'Iowa WSO'),
      entrant('undefined undefined', 'No Member Entries', 'Iowa WSO', { gender: '', weightClass: '', age: 0 }),
      entrant('Real Lifter', '1000002', 'Iowa WSO'),
      entrant('Aleigh Moore', '1000003', 'Your choice regarding cookies on this site'),
    ],
  });

  it('logs what it would delete and deletes nothing by default', async () => {
    const store = fakeMutationCtx(seed());
    await runPaged('migrations:cleanupRosterRows', handlerOf<Paged, void>(cleanupRosterRows), store);
    expect(store.rows('athletes')).toHaveLength(16);
    expect(store.rows('view_hints')).toHaveLength(0);
    const logged = jest.mocked(console.log).mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('4 roster rows to delete');
  });

  it('deletes only the leftovers, through the write path, and is idempotent', async () => {
    const store = fakeMutationCtx(seed());
    const run = handlerOf<Paged, void>(cleanupRosterRows);
    await run(store.ctx, { dryRun: false });
    expect(store.rows('athletes').map((a) => [a.meet, a.name, a.memberId])).toEqual([
      ['Nationals', 'Aarynn Crawley', '4225'],
      ['Nationals', 'Scratched Sam', '1000001'],
      ['Finals', 'Kimberly Wiese', '1027360'],
      ['Finals', 'Lone Oneoff', '140203021'],
      ['Nationals', 'John Smith', '111'],
      ['Nationals', 'John Smith', '222'],
      ['Finals', 'Alex Lee', '123456789'],
      ['Finals', 'Alex Lee', '7654321'],
      ['Finals', 'Pat Real', '234567891'],
      ['Finals', 'Pat Real', '1000009'],
      ['Iowa WSO', 'Pat Real', '234567891'],
      ['Iowa WSO', 'Real Lifter', '1000002'],
    ]);
    expect(store.rows('view_hints').map((h) => `${h.kind}:${h.key}`).sort()).toEqual(
      ['meet:Finals', 'meet:Iowa WSO', 'meet:Nationals', 'meet:Your choice regarding cookies on this site', 'table:athletes'].sort(),
    );
    await run(store.ctx, { dryRun: false });
    expect(store.rows('athletes')).toHaveLength(12);
  });
});

describe('redateEventResults and resultDateProblems (#402)', () => {
  const seed = () => [
    result('Ann Lee', '6959', { meet: 'Summer Open', date: '1963-05-25', total: 150 }),
    result('Bo Kim', '6959', { meet: 'Summer Open', date: '2001-02-03', total: 160 }),
    result('Cy Day', '6959', { meet: 'Summer Open', date: '2025-07-12', total: 170 }),
    result('Di Ray', '6959', { meet: 'Summer Open 2019', date: '2019-07-13', total: 140 }),
  ];
  type Redate = { eventId: string; meet: string; date?: string; dryRun?: boolean };

  it('dry-runs by default, then re-dates only the named rows through the write path', async () => {
    const store = fakeMutationCtx({ lifting_results: seed() });
    const redate = handlerOf<Redate, { redated: number; remaining: number; wrong: number; dates: Record<string, number> }>(redateEventResults);
    const dry = await redate(store.ctx, { eventId: '6959', meet: 'Summer Open', date: '2025-07-12' });
    expect(dry).toMatchObject({ wrong: 2, redated: 0, remaining: 2, dates: { '1963-05-25': 1, '2001-02-03': 1 } });
    expect(store.rows('view_hints')).toHaveLength(0);

    const done = await redate(store.ctx, { eventId: '6959', meet: 'Summer Open', date: '2025-07-12', dryRun: false });
    expect(done).toMatchObject({ redated: 2, remaining: 0 });
    expect(store.rows('lifting_results').map((r) => [r.name, r.date])).toEqual([
      ['Ann Lee', '2025-07-12'],
      ['Bo Kim', '2025-07-12'],
      ['Cy Day', '2025-07-12'],
      ['Di Ray', '2019-07-13'],
    ]);
    expect(JSON.parse(store.rows('athlete_history').find((h) => h.nameKey === 'ann lee')!.json as string)[0].date).toBe('2025-07-12');
    expect(store.rows('view_hints').find((h) => h.kind === 'athlete' && h.key === 'ann lee')?.since).toBe('1963-05-25');
    expect(store.scheduled.map((s) => s.name)).toContain('views:refresh');
    expect(await redate(store.ctx, { eventId: '6959', meet: 'Summer Open', date: '2025-07-12', dryRun: false })).toMatchObject({ redated: 0, remaining: 0 });
  });

  it("never moves another edition's results under a reused event id and title unasked", async () => {
    const dallas = (name: string, date: string) => result(name, '4598', { meet: 'Dallas', date, total: 150 });
    const seed2 = () => [
      ...['A', 'B', 'C', 'D'].map((n) => dallas(`2020 ${n}`, '2020-10-31')),
      dallas('Born Early', '1971-02-03'),
      dallas('Born Late', '1999-08-09'),
      ...['A', 'B', 'C', 'D', 'E'].map((n) => dallas(`2021 ${n}`, '2021-10-24')),
    ];
    type Answer = { crowded: string[]; wrong: number; redated: number; remaining: number };
    const redate = handlerOf<Redate & { keepDates?: string[]; moveDates?: string[] }, Answer>(redateEventResults);
    const store = fakeMutationCtx({ lifting_results: seed2() });
    expect(await redate(store.ctx, { eventId: '4598', meet: 'Dallas', date: '2020-10-31' })).toMatchObject({ crowded: ['2021-10-24'], wrong: 7 });
    await expect(redate(store.ctx, { eventId: '4598', meet: 'Dallas', date: '2020-10-31', dryRun: false })).rejects.toThrow('another edition or day');
    expect(store.rows('lifting_results').filter((r) => r.date === '2021-10-24')).toHaveLength(5);

    expect(await redate(store.ctx, { eventId: '4598', meet: 'Dallas', date: '2020-10-31', dryRun: false, keepDates: ['2021-10-24'] })).toMatchObject({ redated: 2, remaining: 0 });
    const byDate: Record<string, number> = {};
    for (const row of store.rows('lifting_results')) byDate[row.date as string] = (byDate[row.date as string] ?? 0) + 1;
    expect(byDate).toEqual({ '2020-10-31': 6, '2021-10-24': 5 });

    const forced = fakeMutationCtx({ lifting_results: seed2() });
    expect(await redate(forced.ctx, { eventId: '4598', meet: 'Dallas', date: '2020-10-31', dryRun: false, moveDates: ['2021-10-24'] })).toMatchObject({ redated: 7 });
  });

  it('takes the stored meet date when none is given, and refuses a bad one', async () => {
    const store = fakeMutationCtx({ lifting_results: seed(), meets: [{ name: 'Summer Open', startDate: '2025-07-12', endDate: '2025-07-13' }] });
    const redate = handlerOf<Redate, { date: string; wrong: number }>(redateEventResults);
    expect(await redate(store.ctx, { eventId: '6959', meet: 'Summer Open' })).toMatchObject({ date: '2025-07-12', wrong: 2 });
    await expect(redate(store.ctx, { eventId: '6959', meet: 'Summer Open 2019' })).rejects.toThrow('pass the event');
    await expect(redate(store.ctx, { eventId: '6959', meet: 'Summer Open', date: '2025-7-12' })).rejects.toThrow('not a YYYY-MM-DD');
  });

  it('flags one date per lifter, not a meet\'s days or an event\'s editions', async () => {
    expect(suspectResultDates({ '2022-10-08': 1, '2022-10-09': 1, '2022-10-10': 1, '2022-10-11': 1, '2022-10-12': 1, '2022-10-13': 1 })).toBe(true);
    expect(suspectResultDates({ '2026-06-20': 300, '2026-06-21': 280, '2026-06-22': 310, '2026-06-23': 250, '2026-06-24': 200 })).toBe(false);
    expect(suspectResultDates({ '2020-03-01': 40, '2021-03-06': 45 })).toBe(false);
    const store = fakeMutationCtx({ lifting_results: seed() });
    const page = await handlerOf<{ cursor: null }, { groups: unknown[]; isDone: boolean }>(resultDatePage)(store.ctx, { cursor: null });
    expect(page).toMatchObject({
      isDone: true,
      groups: [
        { eventId: '6959', meet: 'Summer Open', dates: { '1963-05-25': 1, '2001-02-03': 1, '2025-07-12': 1 } },
        { eventId: '6959', meet: 'Summer Open 2019', dates: { '2019-07-13': 1 } },
      ],
    });
  });
});

describe('resultDateOutliers (#669)', () => {
  const actionCtx = (store: ReturnType<typeof fakeMutationCtx>) => {
    const queries: Record<string, unknown> = { 'resultDateChecks:resultDatePage': resultDatePage, 'resultDateChecks:eventDateOutliers': eventDateOutliers };
    return { runQuery: (ref: unknown, args: unknown) => handlerOf(queries[getFunctionName(ref as never)])(store.ctx, args) };
  };
  const wintah = (name: string, date: string, total: number) => result(name, '6706', { meet: 'Wicked Wintah Warmah', date, total, age: "Open Men's 89kg" });
  const row = (name: string, date: string, total: number) => ({ id: expect.any(String), name, date, division: "Open Men's 89kg", total });
  const outliers = async (store: ReturnType<typeof fakeMutationCtx>) => {
    const answer = await handlerOf<Record<string, never>, { events: unknown[]; unread: unknown[] }>(resultDateOutliers)(actionCtx(store), {});
    expect(answer.unread).toEqual([]);
    return answer.events;
  };

  it("flags an event whose dated results span over 45 days or hold an unreadable date, never a meet's own days or an undated result", () => {
    expect(spansSeveralMeets({ '2024-01-20': 30, '2024-01-21': 25, '2024-03-05': 1 })).toBe(false);
    expect(spansSeveralMeets({ '2023-12-10': 1, '2024-01-20': 30, '2024-02-28': 1 })).toBe(true);
    expect(spansSeveralMeets({ '2024-01-20': 30, '1970-01-01': 4 })).toBe(false);
    expect(spansSeveralMeets({ '2024-01-20': 30, '2024-13-40': 1 })).toBe(true);
    expect(spansSeveralMeets({})).toBe(false);
    expect(isUnreadableResultDate('2024-13-40')).toBe(true);
    expect(isUnreadableResultDate('1970-01-01')).toBe(false);
  });

  it("counts a result within 45 days of the meet's stored dates as the meet's own", () => {
    const meet = { startDate: '2024-01-01', endDate: '2024-03-15' };
    expect(isNearMeetDate('2024-01-10', meet)).toBe(true);
    expect(isNearMeetDate('2023-11-17', meet)).toBe(true);
    expect(isNearMeetDate('2023-11-16', meet)).toBe(false);
    expect(isNearMeetDate('2024-04-29', meet)).toBe(true);
    expect(isNearMeetDate('2024-04-30', meet)).toBe(false);
    expect(isNearMeetDate('2024-01-10', null)).toBe(false);
    expect(isNearMeetDate('1970-01-01', { startDate: '1970-01-01', endDate: '1970-01-01' })).toBe(false);
  });

  it('chains each date within 45 days of the one before into one cluster, leaving out undated and unreadable dates', () => {
    const dated = (date: string) => ({ date });
    expect(clusterByDate(['2025-01-18', '2024-05-11', '2024-06-20', '1905-01-20', '1970-01-01', '2024-13-40'].map(dated), 45)).toEqual([
      { first: '1905-01-20', last: '1905-01-20', results: [dated('1905-01-20')] },
      { first: '2024-05-11', last: '2024-06-20', results: [dated('2024-05-11'), dated('2024-06-20')] },
      { first: '2025-01-18', last: '2025-01-18', results: [dated('2025-01-18')] },
    ]);
  });

  it("lists every row away from the meet's stored dates, and writes nothing", async () => {
    const store = fakeMutationCtx({
      meets: [{ name: 'Wicked Wintah Warmah', startDate: '2025-01-18', endDate: '2025-01-18' }],
      lifting_results: [
        ...['A', 'B', 'C', 'D'].map((n) => wintah(`Jan ${n}`, '2025-01-18', 200)),
        ...['A', 'B'].map((n) => wintah(`May ${n}`, '2024-05-11', 210)),
        wintah('Old Timer', '1905-01-20', 150),
        wintah('No Date', '1970-01-01', 120),
        wintah('Bad Date', '2024-13-40', 130),
        result('Other Edition', '6706', { meet: 'Wicked Wintah Warmah 2023', date: '2023-01-21' }),
        result('Clean Meet', '7000', { meet: 'Spring Open', date: '2024-04-01' }),
      ],
    });
    const before = store.rows('lifting_results').map((r) => ({ ...r }));
    expect(await outliers(store)).toEqual([
      {
        eventId: '6706',
        meet: 'Wicked Wintah Warmah',
        rows: 9,
        meetDates: { startDate: '2025-01-18', endDate: '2025-01-18' },
        meetRows: 4,
        clusters: [
          { first: '1905-01-20', last: '1905-01-20', results: [row('Old Timer', '1905-01-20', 150)] },
          { first: '2024-05-11', last: '2024-05-11', results: [row('May A', '2024-05-11', 210), row('May B', '2024-05-11', 210)] },
        ],
        unreadable: [row('Bad Date', '2024-13-40', 130)],
      },
    ]);
    expect(store.rows('lifting_results')).toEqual(before);
    expect(store.rows('view_hints')).toEqual([]);
  });

  it("presumes no cluster is the meet's own when its stored dates hold only a minority of the event", async () => {
    const store = fakeMutationCtx({
      meets: [{ name: 'Wicked Wintah Warmah', startDate: '2025-01-18', endDate: '2025-01-18' }],
      lifting_results: [...['A', 'B'].map((n) => wintah(`Jan ${n}`, '2025-01-18', 200)), ...['A', 'B', 'C'].map((n) => wintah(`May ${n}`, '2024-05-11', 210))],
    });
    expect(await outliers(store)).toEqual([
      expect.objectContaining({ meetDates: null, meetRows: 0, clusters: [expect.objectContaining({ first: '2024-05-11' }), expect.objectContaining({ first: '2025-01-18' })] }),
    ]);
  });

  it('presumes no cluster is the meet\'s own when the meet has no stored dates, however many rows each holds', async () => {
    const store = fakeMutationCtx({
      lifting_results: [...['A', 'B'].map((n) => wintah(`Jan ${n}`, '2025-01-18', 200)), ...['A', 'B', 'C'].map((n) => wintah(`May ${n}`, '2024-05-11', 210))],
    });
    expect(await outliers(store)).toEqual([
      expect.objectContaining({
        meetDates: null,
        meetRows: 0,
        clusters: [
          { first: '2024-05-11', last: '2024-05-11', results: [row('May A', '2024-05-11', 210), row('May B', '2024-05-11', 210), row('May C', '2024-05-11', 210)] },
          { first: '2025-01-18', last: '2025-01-18', results: [row('Jan A', '2025-01-18', 200), row('Jan B', '2025-01-18', 200)] },
        ],
      }),
    ]);
  });

  it("leaves out an event whose far-apart dates all lie within 45 days of the meet's stored dates", async () => {
    const store = fakeMutationCtx({
      meets: [{ name: 'Online Qualifier', startDate: '2024-01-01', endDate: '2024-03-15' }],
      lifting_results: [result('Early', '8000', { meet: 'Online Qualifier', date: '2024-01-05' }), result('Late', '8000', { meet: 'Online Qualifier', date: '2024-04-25' })],
    });
    expect(await outliers(store)).toEqual([]);
  });

  it("ignores a meet row of the same name whose dates hold none of the event's results, as another edition's", async () => {
    const store = fakeMutationCtx({
      meets: [{ name: 'Wicked Wintah Warmah', startDate: '2026-01-17', endDate: '2026-01-17' }],
      lifting_results: [wintah('Jan A', '2025-01-18', 200), wintah('May A', '2024-05-11', 210)],
    });
    expect(await outliers(store)).toEqual([
      expect.objectContaining({
        meetDates: null,
        meetRows: 0,
        clusters: [
          { first: '2024-05-11', last: '2024-05-11', results: [row('May A', '2024-05-11', 210)] },
          { first: '2025-01-18', last: '2025-01-18', results: [row('Jan A', '2025-01-18', 200)] },
        ],
      }),
    ]);
  });

  it('measures from the same-named meet whose dates hold most of the event, and from none when the best holds a minority', async () => {
    const seed = [
      ...['A', 'B', 'C'].map((n) => wintah(`Old ${n}`, '2023-01-21', 190)),
      wintah('New A', '2025-01-18', 200),
    ];
    const editions = [
      { name: 'Wicked Wintah Warmah', startDate: '2025-01-18', endDate: '2025-01-18' },
      { name: 'Wicked Wintah Warmah', startDate: '2023-01-21', endDate: '2023-01-21' },
    ];
    expect(await outliers(fakeMutationCtx({ meets: editions, lifting_results: seed }))).toEqual([
      expect.objectContaining({ meetDates: { startDate: '2023-01-21', endDate: '2023-01-21' }, meetRows: 3, clusters: [{ first: '2025-01-18', last: '2025-01-18', results: [row('New A', '2025-01-18', 200)] }] }),
    ]);
    const many = [2019, 2020, 2021, 2022].map((year) => ({ name: 'Wicked Wintah Warmah', startDate: `${year}-01-19`, endDate: `${year}-01-19` }));
    expect(await outliers(fakeMutationCtx({ meets: [...many, ...editions], lifting_results: seed }))).toEqual([
      expect.objectContaining({ meetDates: { startDate: '2023-01-21', endDate: '2023-01-21' }, meetRows: 3 }),
    ]);
    expect(await outliers(fakeMutationCtx({ meets: [editions[0]!], lifting_results: seed }))).toEqual([
      expect.objectContaining({ meetDates: null, meetRows: 0, clusters: [expect.objectContaining({ first: '2023-01-21' }), expect.objectContaining({ first: '2025-01-18' })] }),
    ]);
  });

  it('never trusts a stored meet that holds exactly half of the event', async () => {
    const store = fakeMutationCtx({
      meets: [{ name: 'Wicked Wintah Warmah', startDate: '2025-01-18', endDate: '2025-01-18' }],
      lifting_results: [...['A', 'B'].map((n) => wintah(`Jan ${n}`, '2025-01-18', 200)), ...['A', 'B'].map((n) => wintah(`May ${n}`, '2024-05-11', 210))],
    });
    expect(await outliers(store)).toEqual([expect.objectContaining({ meetDates: null, meetRows: 0 })]);
  });

  it('reports an event it could not read and still lists the rest', async () => {
    const store = fakeMutationCtx({
      lifting_results: [wintah('Jan A', '2025-01-18', 200), wintah('May A', '2024-05-11', 210), result('Big A', '9000', { meet: 'Huge Meet', date: '2020-01-01' }), result('Big B', '9000', { meet: 'Huge Meet', date: '2021-01-01' })],
    });
    const ctx = actionCtx(store);
    const failing = {
      runQuery: (ref: unknown, args: unknown) =>
        (args as { eventId?: string }).eventId === '9000' ? Promise.reject(new Error('more than 10000 results of one event')) : ctx.runQuery(ref, args),
    };
    const answer = await handlerOf<Record<string, never>, { events: { eventId: string }[]; unread: unknown[] }>(resultDateOutliers)(failing, {});
    expect(answer.events.map((event) => event.eventId)).toEqual(['6706']);
    expect(answer.unread).toEqual([{ eventId: '9000', meet: 'Huge Meet', error: 'more than 10000 results of one event' }]);
  });

  it('still lists the events whose results carry about one date per lifter', async () => {
    const store = fakeMutationCtx({
      lifting_results: ['2022-10-08', '2022-10-09', '2022-10-10', '2022-10-11', '2022-10-12'].map((date, i) => result(`L${i}`, '5000', { meet: 'Birthday Meet', date })),
    });
    expect(await handlerOf<Record<string, never>, unknown[]>(resultDateProblems)(actionCtx(store), {})).toEqual([
      { eventId: '5000', meet: 'Birthday Meet', rows: 5, dates: 5, first: '2022-10-08', last: '2022-10-12' },
    ]);
  });
});

describe('deleteUnmaintainedWsoRecords (#412)', () => {
  const wsoRow = (wso: string, weightClass: string): Row => ({ wso, ageCategory: 'Senior', gender: 'Men', weightClass, snatchRecord: 100 });

  it('deletes only the WSOs no job maintains, counts on a dry run, and is idempotent', async () => {
    const store = fakeMutationCtx({ wso_records: [wsoRow('Michigan', '55'), wsoRow('Carolina', '60'), wsoRow('Wisconsin', '+109'), wsoRow('Wisconsin', '109')] });
    const run = handlerOf<{ dryRun?: boolean }, Record<string, number>>(deleteUnmaintainedWsoRecords);
    expect(await run(store.ctx, { dryRun: true })).toEqual({ Michigan: 1, Wisconsin: 2 });
    expect(store.rows('wso_records')).toHaveLength(4);
    expect(store.scheduled).toEqual([]);
    expect(await run(store.ctx, {})).toEqual({ Michigan: 1, Wisconsin: 2 });
    expect(store.rows('wso_records').map((r) => r.wso)).toEqual(['Carolina']);
    expect(store.rows('view_hints')).toEqual([expect.objectContaining({ kind: 'table', key: 'wso_records' })]);
    expect(await run(store.ctx, {})).toEqual({});
  });
});
