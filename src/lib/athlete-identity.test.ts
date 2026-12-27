import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from '../../convex-tests/support/fakeDb';
import examples from '../../fixtures/performances.json';
import { performanceIndexes } from '../../convex/lib/performances';
import { wrappedStats } from '../../convex/lib/wrapped';
import { calculateAthleteMakeRates } from '@/lib/athlete-make-rates';
import { athlete, bests, byNames, recent } from '../../convex/results';
import { resultsByNames, yearBestsOf } from '@/lib/api/results-api';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { countedRowsOfMember, rowsForRequest } from '@/lib/athlete-results-route';
import { bestsLoaded } from '@/lib/athlete-bests';
import { bestsKey } from '@/lib/athletes';
import { sortSessionAthletes } from '@/lib/session-athlete-sort';
import { compareStartListAthletes } from '@/lib/start-list-utils';
import { athleteBestsSaved, forgetBests } from '@/lib/database/athlete-bests-store';
import { getAthleteBestsKey } from '@/lib/database/offline-storage-keys';
import { athleteHistoriesSaved } from '@/lib/database/athlete-history-store';
import {
  fetchApiRecentResultsByNames, fetchAthlete, findAthleteNamesWithoutHistory, getAllCachedLiftingResultsForAthlete, markHistorySynced, markMeetExplicitlyDownloaded, planAthleteHistory, runAthleteHistory, saveMeetAthletes, savePackageEtag,
} from '@/test-support/promised';
import { calculateEstimates } from '@/lib/attempt-estimator';
import { getHistoryCutoffDate, YEAR_BESTS_YEARS } from '@/utils/dateTime';
import { deriveDownloadedBests, emptyBests } from '@/lib/year-bests';
import { failNextWriteOf, storeItem } from '@/test-support/stored';
import { itemAt } from '@/test-support/checked-access';
import { subscribeTestUser } from '@/test-support/subscriber';

answerPremiumReadsWithoutAPass();

const fetchAthleteResults = (request: Parameters<typeof fetchAthlete>[0]) => fetchAthlete(request, getHistoryCutoffDate(YEAR_BESTS_YEARS));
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

function installHistory(results: Record<string, unknown>[] = [result('a', 90, 100), result('b', 85, 115)]) {
  const { ctx } = fakeMutationCtx({
    lifters: ['a', 'b'].map((athleteId) => ({ athleteId, name, nameKey, seenAt: date })),
    lifter_names: [{ nameKey, athleteId: 'a' }, { nameKey: 'old name', athleteId: 'a' }, { nameKey, athleteId: 'b' }, { nameKey: 'other person', athleteId: 'c' }],
    lifter_memberships: [
      { membership: '111111', athleteId: 'a' },
      { membership: '222222', athleteId: 'b' },
      { membership: '333333', athleteId: 'c' },
    ],
    lifting_results: results,
  });
  const handlers: Record<string, unknown> = { 'results:athlete': athlete, 'results:bests': bests, 'results:byNames': byNames, 'results:recent': recent };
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

it('carries a verified member’s unclaimed results into downloads and recent history without borrowing another owner’s rows', async () => {
  const open = { ...result('a', 75, 95), lifterId: undefined, lifterMatch: undefined, meet: 'Unclaimed' };
  const other = { ...open, soleLifterId: 'b', meet: 'Other owner' };
  installHistory([open, other, result('b', 100, 120)]);
  const request = { name, membership: '111111' };
  const online = await fetchAthleteResults(request);
  if (online.kind !== 'results') throw new Error('Expected the verified member');
  const results = await Effect.runPromise(resultsByNames([name], roster));
  await Effect.runPromise(athleteHistoriesSaved([{ name, results }]));
  const cached = await getAllCachedLiftingResultsForAthlete(name);
  const recentRows = await fetchApiRecentResultsByNames([name], '2000-01-01', roster);
  expect(online.rows.map((row) => row.meet)).toEqual(['Unclaimed']);
  for (const rows of [cached, recentRows]) {
    expect(rowsForRequest(rows, request).map((row) => row.meet)).toEqual(['Unclaimed']);
    expect(rowsForRequest(rows, { name, membership: '222222' }).map((row) => row.total)).toEqual([220]);
    expect(rowsForRequest(rows, { name, membership: '333333' })).toEqual([]);
  }
});

it.each(['7', '482913', 'noid:Spring Open:3'])('shows a name’s only lifter for a start-list number that names nobody (%s), online and offline', async (memberId) => {
  installHistory([{ ...result('a', 90, 100), snatch1: 85, snatch2: 90 }]);
  const online = await fetchAthleteResults({ name, membership: memberId });
  expect(online).toMatchObject({ kind: 'results', rows: [{ total: 190 }] });
  const rows = await Effect.runPromise(resultsByNames([name], new Map([[nameKey, new Set([memberId, '111111', '222222'])]])));
  await Effect.runPromise(athleteHistoriesSaved([{ name, results: rows }]));
  const cached = await getAllCachedLiftingResultsForAthlete(name);
  const own = (membership: string) => rowsForRequest(cached, { name, membership }).map((row) => row.total);
  expect(own(memberId)).toEqual([190]);
  expect(own('111111')).toEqual([190]);
  expect(own('222222')).toEqual([]);
  const entrant = { name, memberId, age: 25, club: '', gender: 'Women', weightClass: '63', entryTotal: 0, adaptive: false };
  expect(calculateEstimates([entrant], cached)).toMatchObject([{ bestSnatch: 90 }]);
  expect(calculateEstimates([entrant, { ...entrant, memberId: '111111' }], cached).map(({ bestSnatch }) => bestSnatch)).toEqual([null, 90]);
});

it('shows a name’s only lifter offline for a number the download never asked about', async () => {
  installHistory([result('a', 90, 100)]);
  const rows = await Effect.runPromise(resultsByNames([name], new Map([[nameKey, new Set(['111111'])]])));
  expect(rowsForRequest(rows, { name, membership: '57' })).toHaveLength(1);
});

it.each([
  ['a result marked as theirs', { soleLifterId: 'a' }, 120],
  ['no unclaimed result, which may be a namesake’s in another session', {}, 110],
  ['no unclaimed result of another division', { age: "Open Men's 94kg" }, 110],
])('estimates a linked lifter from %s', async (_what, newest, best) => {
  installHistory([{ ...result('a', 110, 130), snatch1: 105, snatch2: 110 },
    { ...result('a', 120, 140), lifterId: undefined, lifterMatch: undefined, snatch1: 115, snatch2: 120, meet: 'Newest Open', ...newest }]);
  const entrant = { name, memberId: '111111', age: 25, club: '', gender: 'Women', weightClass: '63', entryTotal: 0, adaptive: false };
  const rows = await Effect.runPromise(resultsByNames([name], roster));
  expect(calculateEstimates([entrant], rows)).toMatchObject([{ bestSnatch: best }]);
});

it('gives neither of two entrants who share a name a result that is not known to be theirs', async () => {
  const unlinked = { ...result('a', 120, 140), lifterId: undefined, lifterMatch: undefined, snatch1: 115, snatch2: 120 };
  const entrants = ['111111', '222222'].map((memberId) => ({
    name, memberId, age: 25, club: '', gender: 'Women', weightClass: '63', entryTotal: 0, adaptive: false,
  }));
  const bests = async (results: Record<string, unknown>[]) => {
    installHistory(results);
    return calculateEstimates(entrants, await Effect.runPromise(resultsByNames([name], roster))).map(({ bestSnatch }) => bestSnatch);
  };
  expect(await bests([unlinked])).toEqual([null, null]);
  const twice = [itemAt(entrants, 0), itemAt(entrants, 0)];
  expect(calculateEstimates(twice, await Effect.runPromise(resultsByNames([name], roster))).map(({ bestSnatch }) => bestSnatch)).toEqual([120, 120]);
  expect(await bests([unlinked, { ...result('a', 110, 130), snatch1: 105, snatch2: 110 }])).toEqual([110, null]);
});

it('gives an entrant whose number names nobody the only lifter’s bests from a download, as the server does, though a namesake is entered', async () => {
  installHistory([result('a', 90, 100), { ...result('a', 95, 120), lifterId: undefined, lifterMatch: undefined, meet: 'Newest Open' }]);
  const unknown = { name, memberId: '57' };
  const rows = await Effect.runPromise(resultsByNames([name], new Map([[nameKey, new Set(['111111', '222222', '57'])]])));
  expect(deriveDownloadedBests(countedRowsOfMember(rows, name, unknown.memberId)).total).toBe(215);
  expect((await Effect.runPromise(yearBestsOf([unknown])))[bestsKey(unknown)]?.bestTotal).toBe(215);
});

it('keeps a result matched to someone else of the name out of a lifter’s own bests and rows, online and from a download', async () => {
  installHistory([result('a', 90, 100), { ...result('a', 120, 140), lifterId: undefined, lifterMatch: 'manual', meet: 'Stranger Open' }]);
  const athletes = ['111111', '222222'].map((memberId) => ({ name, memberId }));
  const online = await Effect.runPromise(yearBestsOf(athletes));
  expect(athletes.map((athlete) => online[bestsKey(athlete)]?.bestTotal)).toEqual([190, 0]);
  const rows = await Effect.runPromise(resultsByNames([name], roster));
  expect(athletes.map(({ memberId }) => deriveDownloadedBests(countedRowsOfMember(rows, name, memberId)).total)).toEqual([190, null]);
  expect(rowsForRequest(rows, { name })).toEqual([]);
});

it('keeps a download made before membership checks readable while the name has one lifter', async () => {
  installHistory([result('a', 90, 100)]);
  const legacy = await Effect.runPromise(resultsByNames([name]));
  expect(rowsForRequest(legacy, { name, membership: '111111' })).toHaveLength(1);
});

it('does not claim a name-only row when the member has linked history under another name', async () => {
  const open = { ...result('a', 75, 95), lifterId: undefined, lifterMatch: undefined };
  installHistory([open, { ...result('a', 90, 100), name: 'Old Name', nameKey: 'old name' }]);
  const rows = await Effect.runPromise(resultsByNames([name], roster));
  expect(rowsForRequest(rows, { name, membership: '111111' })).toEqual([]);
});

it('estimates each namesake from their own attempts, once per performance, online and from a download', async () => {
  const first = { ...result('a', 90, 100), snatch1: 85, snatch2: 90 };
  installHistory([first, { ...first, age: 'Junior' },
    { ...result('a', 83, 95), snatch1: 82, snatch2: 83, eventId: '2' },
    { ...result('b', 105, 120), snatch1: 96, snatch2: 105 }]);
  const entrants = ['111111', '222222'].map((memberId) => ({
    name, memberId, age: 25, club: '', gender: 'Women', weightClass: '63', entryTotal: 0, adaptive: false,
  }));
  const results = await Effect.runPromise(resultsByNames([name], roster));
  await Effect.runPromise(athleteHistoriesSaved([{ name, results }]));
  const cached = await getAllCachedLiftingResultsForAthlete(name);
  const recentRows = await fetchApiRecentResultsByNames([name], '2000-01-01', roster);
  for (const rows of [cached, recentRows]) {
    expect(calculateEstimates(entrants, rows)).toMatchObject([
      { id: '111111', bestSnatch: 90, bestCJ: 100, averageSnatchIncrease: { first: 3 } },
      { id: '222222', bestSnatch: 105, bestCJ: 120, averageSnatchIncrease: { first: 9 } },
    ]);
    const legacy = rows.map(({ matched_memberships: _matches, ...row }) => row);
    expect(calculateEstimates(entrants, legacy).map((entry) => entry.bestSnatch)).toEqual([null, null]);
  }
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

it.each([['a'], ['a', 1, null], ['a', ' ', null], ['a', { unclaimedFor: 2 }, null]])('rejects malformed membership evidence (%j)', async (...matches) => {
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
    await saveMeetAthletes(meet, [entrantNamed(memberId)]);
    const pass = await planAthleteHistory(meet, [name], { packageChanged: true, force: true });
    expect(await runAthleteHistory(meet, pass)).toBe('saved');
    await markMeetExplicitlyDownloaded(meet, true);
  };
  await download('Spring Open', '111111');
  await download('Fall Open', '222222');
  const own = async (membership: string) =>
    rowsForRequest(await getAllCachedLiftingResultsForAthlete(name), { name, membership }).map((row) => row.total);
  expect(await own('111111')).toEqual([190]);
  expect(await own('222222')).toEqual([200]);
  await savePackageEtag('Spring Open', '"spring"');
  await savePackageEtag('Fall Open', '"fall"');
  storeItem('meetcal_explicit_meet_downloads', '{damaged');
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  await download('Fall Open', '222222');
  logged.mockRestore();
  expect(await own('111111')).toEqual([190]);
  expect(await own('222222')).toEqual([200]);

  await markMeetExplicitlyDownloaded('Spring Open', false);
  await download('Fall Open', '222222');
  expect(await own('111111')).toEqual([]);
  expect(await own('222222')).toEqual([200]);
});

const entrantNamed = (memberId: string) =>
  ({ memberId, name, age: 26, club: 'Example', gender: 'Women', weightClass: '63', entryTotal: 180, adaptive: false });

const OWN_BESTS = {
  '111111': { snatch_best: 90, cj_best: 100, total: 190 },
  '222222': { snatch_best: 85, cj_best: 115, total: 200 },
  '333333': emptyBests(),
};

const bestsShown = async (memberIds: readonly string[]) => {
  const entrants = memberIds.map((memberId) => entrantNamed(memberId));
  const loaded = await Effect.runPromise(bestsLoaded(entrants));
  return Object.fromEntries(entrants.map((entrant) => [entrant.memberId, loaded[bestsKey(entrant)]]));
};

const downloadRoster = async (memberIds: readonly string[]) => {
  const meet = 'Spring Open';
  await saveMeetAthletes(meet, memberIds.map((memberId) => entrantNamed(memberId)));
  const pass = await planAthleteHistory(meet, [name], { packageChanged: true, force: true });
  return runAthleteHistory(meet, pass);
};

const later = async (days: number, check: () => Promise<void>) => {
  jest.useFakeTimers({ now: Date.now() + days * 24 * 60 * 60 * 1000, doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout'] });
  try {
    await check();
  } finally {
    jest.useRealTimers();
  }
};

const disconnect = () => setApiTransportForTests(async () => Promise.reject(new Error('offline')));

it('shows each lifter of a shared name their own bests, sorts by them, and keeps them apart once stored', async () => {
  installHistory();
  forgetBests();
  expect(await bestsShown(['111111', '222222', '333333'])).toEqual(OWN_BESTS);

  forgetBests();
  disconnect();
  expect(await bestsShown(['222222', '111111'])).toEqual({ '111111': OWN_BESTS['111111'], '222222': OWN_BESTS['222222'] });

  const entrants = ['111111', '222222'].map((memberId) => entrantNamed(memberId));
  const loaded = await Effect.runPromise(bestsLoaded(entrants));
  const order = (sort: 'bestSnatch' | 'bestTotal') => [...entrants].sort(compareStartListAthletes(sort, loaded)).map(({ memberId }) => memberId);
  expect(order('bestSnatch')).toEqual(['111111', '222222']);
  expect(order('bestTotal')).toEqual(['222222', '111111']);
  expect(sortSessionAthletes(entrants, loaded, 'cj', 'desc').map(({ memberId }) => memberId)).toEqual(['222222', '111111']);
});

it.each([
  ['a shared name', [result('a', 90, 100), result('b', 85, 115)], emptyBests(), OWN_BESTS],
  ['a namesake without results', [result('a', 90, 100)], OWN_BESTS['111111'], { ...OWN_BESTS, '222222': emptyBests(), '333333': OWN_BESTS['111111'] }],
])('shows the entrants of %s their own bests from a downloaded meet, offline', async (_kind, results, packaged, expected) => {
  installHistory(results);
  forgetBests();
  await Effect.runPromise(athleteBestsSaved([{ owner: { name }, bests: packaged }], 'package'));
  expect(await downloadRoster(['111111', '222222', '333333'])).toBe('saved');

  disconnect();
  expect(await bestsShown(['111111', '222222', '333333'])).toEqual(expected);
  await Effect.runPromise(athleteBestsSaved([{ owner: { name }, bests: packaged }], 'package'));
  expect(await bestsShown(['111111', '222222', '333333'])).toEqual(expected);
});

it.each([
  ['nothing', [result('a', 90, 100), result('b', 85, 115)], emptyBests(), OWN_BESTS],
  ['the bests of a namesake in another meet', [result('a', 90, 100)], OWN_BESTS['111111'], { '111111': OWN_BESTS['111111'], '222222': emptyBests() }],
])('asks for a known lifter once when the phone holds only %s under the name', async (_kind, results, held, expected) => {
  installHistory(results);
  forgetBests();
  await Effect.runPromise(athleteBestsSaved([{ owner: { name }, bests: held }], 'lookup'));
  const own = { '111111': expected['111111'], '222222': expected['222222'] };
  expect(await bestsShown(['111111', '222222'])).toEqual(own);

  forgetBests();
  disconnect();
  expect(await bestsShown(['111111', '222222'])).toEqual(own);
});

it('reads a downloaded lifter’s newer package bests without asking the server', async () => {
  installHistory([result('a', 90, 100)]);
  forgetBests();
  expect(await downloadRoster(['111111'])).toBe('saved');
  const improved = { snatch_best: 95, cj_best: 105, total: 200 };
  await Effect.runPromise(athleteBestsSaved([{ owner: { name }, bests: improved }], 'package', Date.now() + 1));
  const asked = jest.fn(async () => Promise.reject(new Error('offline')));
  setApiTransportForTests(asked);
  await later(1, async () => expect(await bestsShown(['111111'])).toEqual({ '111111': improved }));
  expect(asked).not.toHaveBeenCalled();
});

it.each([
  ['marked as theirs', { soleLifterId: 'a' }, emptyBests()],
  ['not linked yet, as a namesake without linked results does,', {}, { snatch_best: 95, cj_best: 120, total: 215 }],
])('counts a name’s only lifter’s newest result while it is %s online and downloaded', async (_kind, link, ofNamesake) => {
  const unlinked = { ...result('a', 95, 120), lifterId: undefined, lifterMatch: undefined, meet: 'Newest Open', ...link };
  installHistory([result('a', 90, 100), unlinked]);
  const newest = { snatch_best: 95, cj_best: 120, total: 215 };
  const expected = { '111111': newest, '222222': ofNamesake };
  forgetBests();
  expect(await bestsShown(['111111', '222222'])).toEqual(expected);

  await AsyncStorage.clear();
  forgetBests();
  expect(await downloadRoster(['111111', '222222'])).toBe('saved');
  disconnect();
  expect(await bestsShown(['111111', '222222'])).toEqual(expected);
});

it('replaces a downloaded lifter’s own bests once the name is theirs alone', async () => {
  installHistory();
  forgetBests();
  expect(await downloadRoster(['111111'])).toBe('saved');
  installHistory([result('a', 90, 100), { ...result('a', 85, 115), meet: 'Relinked Open' }]);
  expect(await downloadRoster(['111111'])).toBe('saved');
  disconnect();
  expect(await bestsShown(['111111'])).toEqual({ '111111': { snatch_best: 90, cj_best: 115, total: 200 } });
});

it('downloads a name again when its lifters’ bests could not be stored', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  installHistory();
  failNextWriteOf(getAthleteBestsKey(nameKey, '111111'));
  expect(await downloadRoster(['111111'])).toBe('failed');
  expect(await findAthleteNamesWithoutHistory([name])).toEqual([name]);
});

it('remembers offline that a namesake has no results, though the download knows only the other lifter', async () => {
  installHistory([result('a', 90, 100)]);
  forgetBests();
  expect(await downloadRoster(['111111'])).toBe('saved');
  expect(await bestsShown(['222222'])).toEqual({ '222222': emptyBests() });
  disconnect();
  await later(2, async () => {
    expect(await bestsShown(['222222'])).toEqual({ '222222': emptyBests() });
  });
});

it('downloads the lifters of a shared name again a day later, though the meet did not change', async () => {
  installHistory();
  expect(await downloadRoster(['111111', '222222'])).toBe('saved');
  await markHistorySynced('Spring Open');
  const planned = async () => (await planAthleteHistory('Spring Open', [name], { packageChanged: false, force: false })).names;
  expect(await planned()).toEqual([]);
  await later(1, async () => expect(await planned()).toEqual([name]));
});
