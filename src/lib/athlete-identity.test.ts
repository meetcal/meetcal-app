import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from '../../convex-tests/support/fakeDb';
import examples from '../../fixtures/performances.json';
import { performanceIndexes } from '../../convex/lib/performances';
import { wrappedStats } from '../../convex/lib/wrapped';
import { calculateAthleteMakeRates } from '@/lib/athlete-make-rates';
import { athlete, byNames } from '../../convex/results';
import { resultsByNames } from '@/lib/api/results-api';
import { setApiTransportForTests } from '@/lib/api/transport';
import { rowsForRequest } from '@/lib/athlete-results-route';
import { athleteHistoriesSaved, getAllCachedLiftingResultsForAthlete } from '@/lib/database/athlete-history-store';
import { saveMeetAthletes } from '@/lib/database/meet-data-saves';
import { markMeetExplicitlyDownloaded, planAthleteHistory, runAthleteHistory } from '@/test-support/promised';
import { fetchAthleteResults } from '@/lib/database/queries';
import { deriveDownloadedBests, emptyBests } from '@/lib/year-bests';
import { subscribeTestUser } from '@/test-support/subscriber';

answerPremiumReadsWithoutAPass();

const name = 'Taylor Example';
const nameKey = name.toLowerCase();
const date = new Date().toISOString().slice(0, 10);
const roster = new Map([[nameKey, new Set(['111111', '222222', '333333'])]]);

function result(lifterId: string, snatchBest: number, cjBest: number) {
  return {
    name, nameKey, meet: 'Test Open', date, eventId: '1', federation: 'USAW', age: "Open Women's 63kg",
    lifterId, lifterMatch: 'history', snatchBest, cjBest, total: snatchBest + cjBest, adaptive: false,
  };
}

function installHistory() {
  const { ctx } = fakeMutationCtx({
    lifters: ['a', 'b'].map((athleteId) => ({ athleteId, name, nameKey, seenAt: date })),
    lifter_names: [{ nameKey, athleteId: 'a' }, { nameKey, athleteId: 'b' }, { nameKey: 'other person', athleteId: 'c' }],
    lifter_memberships: [
      { membership: '111111', athleteId: 'a' },
      { membership: '222222', athleteId: 'b' },
      { membership: '333333', athleteId: 'c' },
    ],
    lifting_results: [result('a', 90, 100), result('b', 85, 115)],
  });
  const handlers: Record<string, unknown> = { 'results:athlete': athlete, 'results:byNames': byNames };
  setApiTransportForTests(async (request) => {
    if (request.kind === 'clock') return Date.now();
    return handlerOf(handlers[request.fn])(ctx, request.args);
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
  subscribeTestUser();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

it('keeps the two histories and bests separate from the server through the offline store', async () => {
  installHistory();
  await expect(fetchAthleteResults({ name })).resolves.toMatchObject({ kind: 'choose', lifters: expect.any(Array) });
  const results = await Effect.runPromise(resultsByNames([name], roster));
  await Effect.runPromise(athleteHistoriesSaved([{ name, results }]));
  const cached = await getAllCachedLiftingResultsForAthlete(name);
  expect(cached).toHaveLength(2);
  expect(rowsForRequest(cached, { name })).toEqual([]);
  expect(deriveDownloadedBests(cached)).toEqual(emptyBests());
  for (const [membership, lifter, snatch_best, cj_best, total] of [
    ['111111', 'a', 90, 100, 190],
    ['222222', 'b', 85, 115, 200],
  ] as const) {
    const online = await fetchAthleteResults({ name, membership });
    const yearBests = { snatch_best, cj_best, total };
    expect(online).toMatchObject({ kind: 'results', lifter: { id: lifter }, rows: [{ lifter_id: lifter }], yearBests });
    expect(await fetchAthleteResults({ name, lifter })).toEqual(online);
    const own = rowsForRequest(cached, { name, membership });
    expect(own).toEqual(rowsForRequest(cached, { name, lifter }));
    expect(deriveDownloadedBests(own)).toEqual(yearBests);
  }
  expect(rowsForRequest(cached, { name, membership: '333333' })).toEqual([]);
  expect(rowsForRequest(cached, { name, membership: 'a' })).toEqual([]);
  const legacy = await Effect.runPromise(resultsByNames([name]));
  expect(rowsForRequest(legacy, { name, membership: '111111' })).toEqual([]);
  expect(rowsForRequest(legacy, { name, lifter: 'a' })).toHaveLength(1);
});

it('chunks a large set of membership checks and keeps one copy of each result', async () => {
  const members = Array.from({ length: 101 }, (_, index) => String(100000 + index));
  const sizes: number[] = [];
  setApiTransportForTests(async (request) => {
    if (request.kind === 'clock') return Date.now();
    const entries = request.args.memberships;
    if (!Array.isArray(entries)) throw new Error('Expected membership checks');
    sizes.push(entries.length);
    return { json: JSON.stringify([{ name, lifter_id: 'a' }]), lifter_matches: entries.map(() => 'a') };
  });
  const cached = await Effect.runPromise(resultsByNames([name], new Map([[nameKey, new Set(members)]])));
  expect(sizes).toEqual([100, 1]);
  expect(cached).toMatchObject([{ lifter_id: 'a', matched_memberships: members }]);
});

it.each([['a'], ['a', 1, null], ['a', ' ', null]])('rejects malformed membership evidence (%j)', async (...matches) => {
  setApiTransportForTests(async () => ({ json: '[]', lifter_matches: matches }));
  await expect(Effect.runPromise(resultsByNames([name], roster))).rejects.toThrow(/match/);
});

it('rejects invalid weights in the selected history', async () => {
  setApiTransportForTests(async () => ({
    kind: 'results', lifter: null, json: '[]', prs: { current: { snatch: null, cj: null, total: null } },
    year_bests: { best_snatch: -3, best_cj: 50, best_total: 120 },
  }));
  await expect(fetchAthleteResults({ name })).rejects.toThrow(/year_bests.best_snatch/);
});

it('keeps matching lifts from separate undated meets in the CLI fixture distinct', () => {
  expect(performanceIndexes(examples.undated)).toEqual([0, 1]);
});

it('keeps every division and PR offset while counting attempts once in the app, Wrapped and the CLI fixture', async () => {
  const performances = examples.divisions;
  const rows = performances.map((row) => ({
    ...result('a', row.snatch_best, row.cj_best), eventId: row.event_id, date: row.date, meet: row.meet, age: row.age,
    bodyWeight: row.body_weight, snatch1: row.snatch1, snatch2: row.snatch2, snatch3: row.snatch3,
    cj1: row.cj1, cj2: row.cj2, cj3: row.cj3,
  }));
  const { ctx } = fakeMutationCtx({ lifting_results: rows });
  setApiTransportForTests(async (request) => {
    if (request.kind === 'clock') return Date.now();
    const answer = await handlerOf<unknown, { json: string }>(athlete)(ctx, request.args);
    expect(JSON.parse(answer.json)).toEqual(performances);
    return answer;
  });
  const history = await fetchAthleteResults({ name, lifter: 'a' });
  if (history.kind !== 'results') throw new Error('Expected a selected athlete');
  expect(history.rows).toHaveLength(3);
  expect(history.prs.total).toBe(2);
  const rates = calculateAthleteMakeRates(history.rows);
  expect(rates.totalSnatchAttempts).toBe(6);
  expect(rates.totalCJAttempts).toBe(6);
  expect(rates.snatchMakeRate).toBeCloseTo(200 / 3);
  expect(rates.cjMakeRate).toBeCloseTo(200 / 3);
  const stats = wrappedStats(performances);
  expect(stats.attemptsTaken).toBe(12);
  expect(stats.makePercentage).toBeCloseTo(200 / 3);
});

it('refreshes the shared history for every downloaded meet without forgetting another roster’s verified entry', async () => {
  installHistory();
  const download = async (meet: string, memberId: string) => {
    const entrant = { memberId, name, age: 26, club: 'Example', gender: 'Women', weightClass: '63', entryTotal: 180, adaptive: false };
    await saveMeetAthletes(meet, [entrant]);
    const pass = await planAthleteHistory(meet, [name], { packageChanged: true, force: true });
    expect(await runAthleteHistory(meet, pass)).toBe(true);
    await markMeetExplicitlyDownloaded(meet, true);
  };
  await download('Spring Open', '111111');
  await download('Fall Open', '222222');
  const own = async (membership: string) =>
    rowsForRequest(await getAllCachedLiftingResultsForAthlete(name), { name, membership }).map((row) => row.total);
  expect(await own('111111')).toEqual([190]);
  expect(await own('222222')).toEqual([200]);
  await markMeetExplicitlyDownloaded('Spring Open', false);
  await download('Fall Open', '222222');
  expect(await own('111111')).toEqual([]);
  expect(await own('222222')).toEqual([200]);
});
