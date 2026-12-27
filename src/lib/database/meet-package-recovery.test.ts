import { mockIsNetworkAvailable } from '@/test-support/mocked-network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';
import { createElement, useEffect } from 'react';
import { act } from 'react-test-renderer';
import { useAttemptEstimates } from '@/hooks/useAttemptEstimates';
import { useSessionAthletes } from '@/hooks/useMeetAthletes';
import { useScheduleData } from '@/hooks/useScheduleData';
import { useStartListData } from '@/hooks/useStartListData';
import * as meetsApi from '@/lib/api/meets-api';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { promising } from '@/test-support/promising';
import { promised } from '@/lib/effects';
import { onReconnect } from '@/lib/networkUtils';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { deferred, flushEffects, until } from '@/test-support/async';
import { installMeetServer, taggedPackage } from '@/test-support/meet-server';
import { clearStorage, failNextWriteOf, removeStoredItem, seedStorage, storedItem, storedItems, storedJson, storedKeys, storeItem, whileRemovalsFail } from '@/test-support/stored';
import { clearAllAthleteHistory, clearMeetData, getAllCachedLiftingResultsForAthlete, getMeetData, getMeetLiftingResults, getSessionAthletesFromMeetCache, isMeetExplicitlyDownloaded, saveMeetAthletes, saveSessionAthletes } from '@/test-support/promised';
import { apiFailure } from '@/test-support/recording-transport';
import { renderHook, renderTree } from '@/test-support/render';
import { subscribeTestUser } from '@/test-support/subscriber';
import { athleteRow, resultRow } from '@/test-support/wire-rows';
import { mockMeetEventsMoved } from '@/test-support/mocked-calendar';
import { meetAthletesSaved } from './meet-data-saves';
import { prefetchCriticalMeetData, prefetchMeetData } from '@/test-support/promised-prefetch';
import { downloadSyncTime } from './meet-package-health';
import { captureClearEpoch, withMeetClear } from './offline-clears';
import { meetDownloaded } from './offline-datasets';
import { athletesStorageKey, getAthleteHistoryKey, getSessionAthletesKey, liftingResultsStorageKey, packageStorageKey, scheduleStorageKey } from './offline-storage-keys';
import { latestRoster } from './queries';
import { scheduleResource } from './schedule-resource';
import { SyncManager } from './sync-manager';
import { setAccessPassSource } from '@/test-support/promised-pass';

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));
jest.mock('@/lib/api/meets-api', () => ({ __esModule: true, ...jest.requireActual('@/lib/api/meets-api') }));
jest.mock('@/utils/calendar', () => jest.requireActual<typeof import('@/test-support/mocked-calendar')>('@/test-support/mocked-calendar').mockedCalendar());

const getDownloadSyncTime = promising(downloadSyncTime);
const downloadMeetForOffline = promising(meetDownloaded);

const meet = 'Riverbend Open';
const name = 'Avery Vale';
const result = (total: number) => ({ ...resultRow, name, meet, total, date: '2026-09-12', event_id: '910001' });
const startTime = (total: number) => (total === 143 ? '09:00:00' : '11:00:00');
const packagedSchedule = (total: number) => [
  { date: '2026-09-12', sessions: [{ session_id: 1, start_time: startTime(total), platforms: [{ platform: 'Blue', weight_class: '63' }] }] },
];
const fixture = (total: number, results = [result(total)]) => taggedPackage([name], `"${total}"`, {
  athletes: [{ ...athleteRow, name, session_number: 1, entry_total: total }],
  schedule: packagedSchedule(total),
  meet_results: results,
});
const publicSchedule = (total: number) => [
  { date: '2026-09-12', session_id: 1, platform: 'Blue', weight_class: '63', start_time: startTime(total), weigh_in_time: '07:00:00' },
];
const publicRoster = (total: number) => [
  { ...athleteRow, name, session_number: 1, entry_total: total, date: '2026-09-12', start_time: startTime(total), weigh_in_time: '07:00:00' },
];

async function snapshot() {
  const { schedule, athletes } = await getMeetData(meet);
  const session = await getSessionAthletesFromMeetCache(meet, 1, 'Blue');
  return [schedule?.[0]?.sessions[0]?.startTime, athletes[0]?.entryTotal, session[0]?.entryTotal];
}

async function storeAsShippedBuild() {
  const { schedule, athletes } = await getMeetData(meet);
  removeStoredItem(packageStorageKey(meet));
  storeItem(scheduleStorageKey(meet), JSON.stringify(schedule));
  storeItem(athletesStorageKey(meet), JSON.stringify(athletes));
  storeItem(getSessionAthletesKey(meet, 1, 'Blue'), JSON.stringify(athletes));
  storeItem('meetcal_offline_store', JSON.stringify({ meets: { [meet]: { lastSyncTime: 2_000, athletesSyncedAt: 1_000 } } }));
}

async function expectNoMixWithDamagedDownloads() {
  storeItem('meetcal_explicit_meet_downloads', '{');
  installMeetServer({ schedule: () => publicSchedule(146), roster: refused, plainRoster: refused }, { retryReads: false });
  await prefetchCriticalMeetData(meet).catch(() => undefined);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
}

async function whileUnreadable(unreadable: string, work: () => Promise<unknown>) {
  const getItem = jest.mocked(AsyncStorage.getItem);
  const read = getItem.getMockImplementation()!;
  getItem.mockImplementation((key) => (key === unreadable ? Promise.reject(new Error('disk')) : read(key)));
  try {
    await work();
  } finally {
    getItem.mockImplementation(read);
  }
}

async function scheduleTabStillLoading(shown: string) {
  const early = deferred<ReturnType<typeof publicSchedule>>();
  const answers = [early.promise];
  const server = installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)], schedule: () => answers.shift() ?? publicSchedule(146) }, { retryReads: false });
  const scheduleTab = renderHook(() => useScheduleData(shown));
  await flushEffects();
  return { early, server, scheduleTab };
}

const refused = () => Promise.reject(new Error('refused'));
const withoutPass = () => Promise.reject(apiFailure(403));

beforeEach(async () => {
  clearStorage();
  subscribeTestUser();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  installMeetServer({ packageForMeet: () => fixture(143), history: () => [result(143)] });
  await downloadMeetForOffline({ name: meet });
});

afterEach(() => {
  jest.restoreAllMocks();
  setApiTransportForTests(null);
});

it('keeps the schedule, roster and session together on write failure and publishes the corrected package on retry', async () => {
  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  failNextWriteOf(packageStorageKey(meet), 'disk');
  await expect(prefetchMeetData(meet)).rejects.toThrow('meet_package');
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  failNextWriteOf(getAthleteHistoryKey('avery vale'), 'disk');
  await expect(prefetchMeetData(meet)).rejects.toThrow('athlete_history');
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  expect(await getDownloadSyncTime(meet)).toBeNull();
  await prefetchMeetData(meet);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
});

it.each([
  ['schedule', []],
  ['schedule', [{ date: 'September 12, 2026', fullDate: '2026-09-12', sessions: [] }]],
  ['athletes', []],
  ['package', null],
  ['results', null],
  ['results', 'AAAA'],
  ['history', null],
  ['history', 'AAAA'],
])('repairs a stored %s replaced by %j after an unchanged answer', async (part, damage) => {
  const key = packageStorageKey(meet);
  if (part === 'schedule' || part === 'athletes') storeItem(key, JSON.stringify({ ...Object(storedJson(key)), [part]: damage }));
  else if (part === 'package') removeStoredItem(key);
  else {
    const prefix = part === 'results' ? liftingResultsStorageKey(meet) : getAthleteHistoryKey('avery vale');
    const chunk = storedKeys().find((entry) => entry.startsWith(`${prefix}__chunk_`));
    if (!chunk) throw new Error('Expected a stored chunk');
    if (typeof damage === 'string') storeItem(chunk, damage);
    else removeStoredItem(chunk);
  }
  expect(await getDownloadSyncTime(meet)).toBeNull();
  let first = true;
  const server = installMeetServer({ packageForMeet: () => {
    if (!first) return fixture(143);
    first = false;
    return { etag: '"143"' };
  }, history: () => [result(143)] });
  await prefetchMeetData(meet);
  expect(server.packageTags()).toEqual(part === 'history' ? ['"143"'] : ['"143"', undefined]);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
});

it('reads the changed histories again when the app was killed before it listed them', async () => {
  const bestsKey = '@meet_package_year_bests_v1';
  removeStoredItem(bestsKey);
  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  let leftBehind: Record<string, string> = {};
  const setItem = jest.mocked(AsyncStorage.setItem);
  const write = setItem.getMockImplementation();
  setItem.mockImplementation(async (key, value) => {
    await write?.(key, value);
    if (key === bestsKey) leftBehind = { ...storedItems() };
  });
  await prefetchMeetData(meet);
  if (write) setItem.mockImplementation(write);
  expect(leftBehind[bestsKey]).toBeDefined();

  clearStorage();
  seedStorage(leftBehind);
  expect(await getDownloadSyncTime(meet)).toBeNull();
  await prefetchMeetData(meet);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
});

it('coalesces a reconnect burst and cancels a queued forced refresh on clear without losing shared history', async () => {
  const other = 'Second Meet';
  await downloadMeetForOffline({ name: other });
  const answer = deferred<ReturnType<typeof fixture>>();
  const server = installMeetServer({ packageForMeet: () => answer.promise });
  const manager = new SyncManager(meet);
  manager.start();
  try {
    const reconnect = jest.mocked(onReconnect).mock.calls.at(-1)?.[0];
    for (let index = 0; index < 10; index++) reconnect?.();
    await until(() => server.packageTags().length === 1);
    const queued = prefetchMeetData(meet, { forceHistoryRefresh: true }).catch((error: unknown) => error);
    const clearing = clearMeetData(meet);
    answer.resolve(fixture(146));
    await clearing;
    expect(await queued).toBeInstanceOf(Error);
    expect(server.asked()).toEqual(['meets:packageForMeet']);
    expect(await isMeetExplicitlyDownloaded(meet)).toBe(false);
    expect(await AsyncStorage.getItem(packageStorageKey(meet))).toBeNull();
    expect(await snapshot()).toEqual([undefined, undefined, undefined]);
    expect(await getDownloadSyncTime(other)).toBeGreaterThan(0);
    expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 143 }]);
  } finally {
    manager.stopSync();
  }
});

it.each(['a complete download', 'an interrupted first download'])('refreshes %s through the public reads only with a schedule and roster that agree', async (start) => {
  if (start === 'an interrupted first download') {
    await clearMeetData(meet);
    failNextWriteOf(getAthleteHistoryKey('avery vale'), 'disk');
    await expect(downloadMeetForOffline({ name: meet })).rejects.toThrow('athlete_history');
    expect(await isMeetExplicitlyDownloaded(meet)).toBe(false);
  }
  for (const roster of [publicRoster(143), []]) {
    installMeetServer({ schedule: () => publicSchedule(146), roster: () => roster });
    await prefetchCriticalMeetData(meet);
    expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  }

  const server = installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) });
  await prefetchCriticalMeetData(meet);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  expect(server.asked()).not.toContain('meets:packageForMeet');

  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  await downloadMeetForOffline({ name: meet });
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
});

it('keeps the newest history when two downloads that share an athlete are answered in reverse', async () => {
  const early = deferred<ReturnType<typeof result>[]>();
  const slow = installMeetServer({ packageForMeet: () => fixture(146), history: () => early.promise });
  const first = prefetchMeetData(meet);
  await until(() => slow.historyBatches().length === 1);

  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  await downloadMeetForOffline({ name: 'Second Meet' });
  early.resolve([result(143)]);
  await first;

  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
});

it('does not write a session roster that was requested before a clear', async () => {
  const [athlete] = (await getMeetData(meet)).athletes;
  if (!athlete) throw new Error('Expected a stored athlete');
  const requestedAt = captureClearEpoch();
  await clearMeetData(meet);
  await saveSessionAthletes(meet, 1, 'Blue', [athlete], requestedAt);
  expect(await AsyncStorage.getItem(getSessionAthletesKey(meet, 1, 'Blue'))).toBeNull();
});

it('does not store session athletes the estimator asked for before a clear', async () => {
  await clearMeetData(meet);
  const answer = deferred<ReturnType<typeof publicRoster>>();
  const server = installMeetServer({ roster: () => answer.promise }, { retryReads: false });
  renderHook(() => useAttemptEstimates({ meet, sessionNumber: 1, platform: 'Blue', hasValidParams: true }));
  await flushEffects();
  expect(server.asked()).toEqual(['meets:athletesSessions']);
  await clearMeetData(meet);
  answer.resolve(publicRoster(143));
  await flushEffects();
  expect(server.asked()).toEqual(['meets:athletesSessions', 'results:recent']);
  expect(storedItem(getSessionAthletesKey(meet, 1, 'Blue'))).toBeUndefined();
});

it('drops the old results when the corrected package has none', async () => {
  installMeetServer({ packageForMeet: () => fixture(146, []), history: () => [] });
  await prefetchMeetData(meet);
  expect(storedKeys().filter((key) => key.startsWith(liftingResultsStorageKey(meet)))).toEqual([]);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toEqual([]);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
});

it('saves the corrected roster with the schedule when the Schedule tab is pulled to refresh', async () => {
  installMeetServer({ schedule: () => publicSchedule(143), roster: () => publicRoster(143) });
  const scheduleTab = renderHook(() => useScheduleData(meet));
  await flushEffects();
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) });
  await act(() => scheduleTab.current.refreshSchedule());
  await flushEffects();
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it('moves the calendar events to a corrected schedule when the Start List closes while it is being saved', async () => {
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) });
  mockMeetEventsMoved.mockClear();
  let refresh = async () => {};
  function StartList() {
    const list = useStartListData(meet);
    useEffect(() => {
      refresh = list.refresh;
    });
    return null;
  }
  const screen = renderTree(createElement(StartList));
  await flushEffects();
  const disk = deferred<void>();
  const setItem = jest.mocked(AsyncStorage.setItem);
  const write = setItem.getMockImplementation()!;
  let isWriting = false;
  setItem.mockImplementation(async (key, value) => {
    if (key === packageStorageKey(meet)) {
      isWriting = true;
      await disk.promise;
    }
    return write(key, value);
  });
  try {
    act(() => void refresh());
    await act(() => until(() => isWriting));
    act(() => screen.unmount());
    disk.resolve();
    await flushEffects();
    await flushEffects();
    expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
    expect(mockMeetEventsMoved).toHaveBeenCalledTimes(1);
  } finally {
    setItem.mockImplementation(write);
  }
});

it("keeps a shipped download together and current through the public reads when the package is refused", async () => {
  await storeAsShippedBuild();
  const manager = new SyncManager(meet);
  installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(146), roster: refused, plainRoster: refused }, { retryReads: false });
  await promised(manager.syncIfNeeded());
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);

  installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
  await promised(manager.syncIfNeeded());
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(2_000);
});

it('calls a shipped download synced only while its schedule, roster, results and histories are readable', async () => {
  const chunkOf = (key: string) => storedKeys().find((stored) => stored.startsWith(`${key}__chunk_`)) ?? '';
  for (const key of [scheduleStorageKey(meet), athletesStorageKey(meet), chunkOf(liftingResultsStorageKey(meet)), chunkOf(getAthleteHistoryKey('avery vale'))]) {
    await storeAsShippedBuild();
    expect(await getDownloadSyncTime(meet)).toBe(2_000);
    const value = storedItem(key) ?? '';
    removeStoredItem(key);
    expect(await getDownloadSyncTime(meet)).toBeNull();
    storeItem(key, value);
    await prefetchMeetData(meet);
  }
});

it.each([
  ['no schedule yet', { schedule: [] }],
  ['no roster yet', { athletes: [], meet_results: [] }],
  ['one malformed athlete', { athletes: [{ ...athleteRow, name, session_number: 1 }, { ...athleteRow, name: 'Bad Row', session_number: 0 }] }],
])('downloads a meet with %s', async (_case, parts) => {
  installMeetServer({ packageForMeet: () => taggedPackage([name], '"new"', parts), history: () => [result(143)] });
  await downloadMeetForOffline({ name: 'New Meet' });
  expect(await getDownloadSyncTime('New Meet')).toBeGreaterThan(0);
});

it('never falls back to older separate copies when the package is damaged', async () => {
  await storeAsShippedBuild();
  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  await prefetchMeetData(meet);
  const { athletes } = await getMeetData(meet);
  await saveSessionAthletes(meet, 1, 'Blue', athletes, captureClearEpoch());
  storeItem(packageStorageKey(meet), '{');
  expect(await snapshot()).toEqual([undefined, undefined, undefined]);

  installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
  await promised(new SyncManager(meet).syncIfNeeded());
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  expect(await getDownloadSyncTime(meet)).toBeNull();
});

it('asks for the package again when a newer schedule and roster were saved while it was on its way', async () => {
  const early = [deferred<ReturnType<typeof fixture>>(), deferred<ReturnType<typeof fixture>>()];
  let total = 145;
  let asked = 0;
  installMeetServer({
    packageForMeet: () => early[asked++]?.promise ?? fixture(146),
    schedule: () => publicSchedule(total),
    roster: () => publicRoster(total),
    history: () => [result(146)],
  });
  const downloading = prefetchMeetData(meet);
  for (const answer of early) {
    const turn = asked;
    await until(() => asked > 0 && asked >= turn);
    await prefetchCriticalMeetData(meet);
    total += 1;
    const before = asked;
    answer.resolve(fixture(144));
    await until(() => asked > before);
  }
  await downloading;
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it('accepts a roster the server could not time, but not the fallback roster that never has times', async () => {
  const untimed = publicRoster(146).map((row) => ({ ...row, date: null, start_time: null, weigh_in_time: null }));
  installMeetServer({ schedule: () => publicSchedule(146), roster: refused, plainRoster: () => untimed }, { retryReads: false });
  await prefetchCriticalMeetData(meet);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);

  installMeetServer({ schedule: () => publicSchedule(146), roster: () => untimed });
  await prefetchCriticalMeetData(meet);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it('reports storage that cannot be read instead of calling the download incomplete', async () => {
  jest.mocked(AsyncStorage.getMany).mockRejectedValueOnce(new Error('disk'));
  await expect(getDownloadSyncTime(meet)).rejects.toThrow('disk');
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
});

it('keeps a complete copy complete when a forced refresh is interrupted', async () => {
  const before = await getDownloadSyncTime(meet);
  installMeetServer({ packageForMeet: () => ({ etag: '"143"' }), history: () => [result(144)] });
  failNextWriteOf(getAthleteHistoryKey('avery vale'), 'disk');
  await expect(prefetchMeetData(meet, { forceHistoryRefresh: true })).rejects.toThrow('athlete_history');
  expect(await getDownloadSyncTime(meet)).toBe(before);
});

it('answers a schedule read made after a clear even while a cancelled one is still in flight', async () => {
  const early = deferred<ReturnType<typeof publicSchedule>>();
  installMeetServer({ schedule: () => early.promise });
  const cancelled = promised(scheduleResource.revalidate(meet)).catch((error: unknown) => error);
  await flushEffects();
  await clearMeetData(meet);
  const wanted = promised(scheduleResource.revalidate(meet));
  await flushEffects();
  early.resolve(publicSchedule(146));
  expect((await wanted).data[0]?.sessions[0]?.startTime).toBe('11:00 AM');
  expect(await cancelled).toMatchObject({ data: [{ sessions: [{ startTime: '11:00 AM' }] }] });
});

it('loads the Start List once a clear that was running when it opened has finished', async () => {
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) });
  await clearMeetData(meet);
  const cleared = deferred<void>();
  const clearing = promised(withMeetClear(meet, Effect.promise(() => cleared.promise)));
  const startList = renderHook(() => useStartListData(meet));
  await flushEffects();
  cleared.resolve();
  await clearing;
  await flushEffects();
  await flushEffects();
  expect(storedKeys().filter((key) => key.includes('schedule') || key.includes('athletes_'))).toEqual([]);
  expect(startList.current).toMatchObject({ loading: false, loadFailure: null, athletes: [{ entryTotal: 146 }] });
});

it('retries on the next reconnect when a lost connection cut the sync off', async () => {
  const manager = new SyncManager(meet);
  installMeetServer({ packageForMeet: () => Promise.reject(new TypeError('Network request failed')), schedule: refused, roster: refused, plainRoster: refused }, { retryReads: false });
  mockIsNetworkAvailable.mockResolvedValueOnce(true).mockResolvedValue(false);
  manager.start();
  try {
    const reconnect = jest.mocked(onReconnect).mock.calls.at(-1)?.[0];
    await expect(promised(manager.syncIfNeeded())).rejects.toThrow('meet_package');
    mockIsNetworkAvailable.mockResolvedValue(true);
    const server = installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
    reconnect?.();
    await until(() => server.historyBatches().length === 1);
  } finally {
    manager.stopSync();
  }
});

it('keeps the stored schedule and roster but takes new results when the server empties the roster', async () => {
  installMeetServer({
    packageForMeet: () => taggedPackage([], '"empty"', { athletes: [], schedule: [], meet_results: [result(146)] }),
    history: () => [result(146)],
  });
  await prefetchMeetData(meet);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
});

it('does not mix a shipped copy when the list of downloads cannot be read', async () => {
  await storeAsShippedBuild();
  installMeetServer({ schedule: () => publicSchedule(146), roster: refused, plainRoster: refused }, { retryReads: false });
  const readItem = jest.mocked(AsyncStorage.getItem).getMockImplementation()!;
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
    if (key === 'meetcal_explicit_meet_downloads') throw new Error('disk');
    return readItem(key);
  });
  await prefetchCriticalMeetData(meet).catch(() => undefined);
  await promised(scheduleResource.revalidate(meet));
  jest.mocked(AsyncStorage.getItem).mockImplementation(readItem);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
});

it('does not mix a shipped copy when the list of downloads is damaged, and refreshes it whole', async () => {
  await storeAsShippedBuild();
  await expectNoMixWithDamagedDownloads();

  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  await promised(new SyncManager(meet).syncIfNeeded());
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(2_000);
});

it.each([
  ['is empty', {}],
  ['has a schedule but no roster', { schedule: packagedSchedule(143) }],
])('fails a first download whose package %s instead of erasing the roster that was browsed', async (_case, parts) => {
  const browsed = 'Browsed Open';
  installMeetServer({
    schedule: () => publicSchedule(143),
    roster: () => publicRoster(143),
    packageForMeet: () => taggedPackage([], '"empty"', { athletes: [], schedule: [], meet_results: [], ...parts }),
  });
  await prefetchCriticalMeetData(browsed);
  await expect(downloadMeetForOffline({ name: browsed })).rejects.toThrow('meet_package');
  const { schedule, athletes } = await getMeetData(browsed);
  expect([schedule?.length, athletes.length]).toEqual([1, 1]);
  expect(await isMeetExplicitlyDownloaded(browsed)).toBe(false);
});

it('downloads a browsed meet whose schedule the server has withdrawn', async () => {
  const browsed = 'Browsed Open';
  installMeetServer({
    schedule: () => publicSchedule(143),
    roster: () => publicRoster(143),
    packageForMeet: () => taggedPackage([name], '"withdrawn"', { schedule: [], athletes: [{ ...athleteRow, name, session_number: 1 }], meet_results: [] }),
    history: () => [result(143)],
  });
  await prefetchCriticalMeetData(browsed);
  await downloadMeetForOffline({ name: browsed });
  expect(await getMeetData(browsed)).toMatchObject({ schedule: [], athletes: [{ name }] });
  expect(await getDownloadSyncTime(browsed)).toBeGreaterThan(0);
});

it.each([
  ['the warm-up', () => prefetchCriticalMeetData(meet)],
  ['the periodic sync', () => promised(new SyncManager(meet).syncIfNeeded())],
])('keeps the stored schedule and roster when %s finds the schedule withdrawn and a newer roster', async (_case, refreshed) => {
  const untimed = publicRoster(146).map((row) => ({ ...row, session_number: 2, date: null, start_time: null, weigh_in_time: null }));
  installMeetServer({ packageForMeet: withoutPass, schedule: () => [], roster: () => untimed }, { retryReads: false });
  await refreshed();
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
});

it.each([
  ['keeps the stored results', null, [{ total: 143 }]],
  ['drops results that cannot be read', 'AAAA', []],
])('%s and stays synced when the server empties the whole package', async (_case, damage, kept) => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const chunk = storedKeys().find((key) => key.startsWith(`${liftingResultsStorageKey(meet)}__chunk_`)) ?? '';
  if (damage) storeItem(chunk, damage);
  installMeetServer({ packageForMeet: () => taggedPackage([], '"empty"', { athletes: [], schedule: [], meet_results: [] }), history: () => [result(143)] });
  await prefetchMeetData(meet);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  expect(await getMeetLiftingResults(meet)).toMatchObject(kept);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
});

it('keeps the sync time of a whole package when its replacement cannot be written', async () => {
  const syncedAt = await getDownloadSyncTime(meet);
  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  failNextWriteOf(packageStorageKey(meet), 'disk');
  await expect(prefetchMeetData(meet)).rejects.toThrow('meet_package');
  expect(await getDownloadSyncTime(meet)).toBe(syncedAt);
});

it('never saves an answer that was asked for before the stored package', async () => {
  const early = { schedule: deferred<ReturnType<typeof publicSchedule>>(), roster: deferred<ReturnType<typeof publicRoster>>() };
  let isSlow = true;
  installMeetServer({
    schedule: () => (isSlow ? early.schedule.promise : publicSchedule(146)),
    roster: () => (isSlow ? early.roster.promise : publicRoster(146)),
    packageForMeet: () => fixture(146),
    history: () => [result(146)],
  });
  const abandoned = [promised(scheduleResource.revalidate(meet)), Effect.runPromise(latestRoster(meet, null))];
  await flushEffects();
  isSlow = false;

  await prefetchMeetData(meet);
  const refreshing = prefetchCriticalMeetData(meet);
  await flushEffects();
  early.schedule.resolve(publicSchedule(143));
  early.roster.resolve(publicRoster(143));
  expect(await refreshing).toBe(true);
  await Promise.all(abandoned);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it('syncs again on the next foreground when the refreshed schedule and roster could not be saved', async () => {
  installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  failNextWriteOf(packageStorageKey(meet), 'disk');
  expect(await prefetchCriticalMeetData(meet)).toBe(false);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  expect(await prefetchCriticalMeetData(meet)).toBe(true);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it('keeps another shipped download incomplete after a damaged pending list is replaced', async () => {
  await storeAsShippedBuild();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  storeItem('@meet_history_pending_v1', '{');
  installMeetServer({ packageForMeet: () => taggedPackage([], '"none"', { athletes: [], schedule: [], meet_results: [] }) });
  await downloadMeetForOffline({ name: 'Other Meet' });
  expect(storedItem('@meet_history_pending_v1')).not.toBe('{');
  expect(await getDownloadSyncTime(meet)).toBeNull();
});

it('keeps a shipped download without results or an etag whole when the list of downloads is damaged', async () => {
  await storeAsShippedBuild();
  for (const key of storedKeys()) if (key.startsWith(liftingResultsStorageKey(meet)) || key === '@meet_package_etag_v1') removeStoredItem(key);
  await expectNoMixWithDamagedDownloads();
});

it('notices results that disappear from a shipped download after a public refresh', async () => {
  await storeAsShippedBuild();
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) });
  await prefetchCriticalMeetData(meet);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
  removeStoredItem(liftingResultsStorageKey(meet));
  expect(await getDownloadSyncTime(meet)).toBeNull();
});

it('fetches again when a package lands while the refreshed schedule and roster are on their way', async () => {
  const late = deferred<ReturnType<typeof publicRoster>>();
  let total = 145;
  let asked = 0;
  installMeetServer({
    schedule: () => publicSchedule(total),
    roster: () => (asked++ === 0 ? late.promise : publicRoster(total)),
    packageForMeet: () => fixture(144),
    history: () => [result(144)],
  });
  const refreshing = prefetchCriticalMeetData(meet);
  await until(() => asked === 1);
  await prefetchMeetData(meet);
  const syncedAt = await getDownloadSyncTime(meet);
  expect(syncedAt).toBeGreaterThan(0);
  total = 146;
  late.resolve(publicRoster(145));
  expect(await refreshing).toBe(true);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  expect(await getDownloadSyncTime(meet)).toBe(syncedAt);
});

it('syncs again on the next reconnect when the package was refused and the public reads fell short', async () => {
  const manager = new SyncManager(meet);
  installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(146), roster: refused, plainRoster: refused }, { retryReads: false });
  manager.start();
  try {
    const reconnect = jest.mocked(onReconnect).mock.calls.at(-1)?.[0];
    await promised(manager.syncIfNeeded());
    installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
    reconnect?.();
    await flushEffects();
    await flushEffects();
    expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
  } finally {
    manager.stopSync();
  }
});

it('starts its own download when the account changed during the one under way', async () => {
  const answer = deferred<ReturnType<typeof fixture>>();
  let asked = 0;
  const packageForMeet = () => {
    asked += 1;
    return answer.promise;
  };
  const server = installMeetServer({ packageForMeet, history: () => [result(146)] }, { retryReads: false });
  const earlier = prefetchMeetData(meet).catch((error: unknown) => error);
  await until(() => asked === 1);
  subscribeTestUser();
  const own = prefetchMeetData(meet);
  const forced = prefetchMeetData(meet, { forceHistoryRefresh: true });
  answer.resolve(fixture(146));

  expect(await earlier).toBeInstanceOf(Error);
  await expect(own).resolves.toBeUndefined();
  await expect(forced).resolves.toBeUndefined();
  expect(server.historyBatches()).toEqual([[name], [name]]);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it('keeps the pair current while the subscription cannot be checked, and finishes on the next reconnect', async () => {
  const manager = new SyncManager(meet);
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
  setAccessPassSource(() => Promise.reject(new SubscriptionUnchecked()));
  const syncedAt = await getDownloadSyncTime(meet);
  await new Promise((resolve) => setTimeout(resolve, 5));
  manager.start();
  try {
    const reconnect = jest.mocked(onReconnect).mock.calls.at(-1)?.[0];
    await expect(promised(manager.syncIfNeeded())).rejects.toBeInstanceOf(SubscriptionUnchecked);
    expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
    expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 143 }]);
    expect(await getDownloadSyncTime(meet)).toBe(syncedAt);

    subscribeTestUser();
    const server = installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] }, { retryReads: false });
    reconnect?.();
    await until(() => server.historyBatches().length === 1);
    await flushEffects();
    expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
    expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
  } finally {
    manager.stopSync();
  }
});

it('calls a shipped download whole when nothing was published, but not when its results or pending list are damaged', async () => {
  await storeAsShippedBuild();
  const results = storedItem(liftingResultsStorageKey(meet)) ?? '';
  for (const damage of ['{}', '[1,2]']) {
    storeItem(liftingResultsStorageKey(meet), damage);
    expect(await getDownloadSyncTime(meet)).toBeNull();
  }
  storeItem(liftingResultsStorageKey(meet), results);
  storeItem('@meet_history_pending_v1', '{');
  expect(await getDownloadSyncTime(meet)).toBeNull();
  removeStoredItem('@meet_history_pending_v1');
  expect(await getDownloadSyncTime(meet)).toBe(2_000);

  removeStoredItem(liftingResultsStorageKey(meet));
  removeStoredItem(scheduleStorageKey(meet));
  storeItem(athletesStorageKey(meet), '[]');
  expect(await getDownloadSyncTime(meet)).toBe(2_000);
});

it('repairs a shipped download without a schedule once a public refresh confirms that none is published', async () => {
  await storeAsShippedBuild();
  removeStoredItem(scheduleStorageKey(meet));
  expect(await getDownloadSyncTime(meet)).toBeNull();
  const untimed = publicRoster(143).map((row) => ({ ...row, date: null, start_time: null, weigh_in_time: null }));
  installMeetServer({ packageForMeet: withoutPass, schedule: () => [], roster: () => untimed }, { retryReads: false });
  await promised(new SyncManager(meet).syncIfNeeded());
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(2_000);
});

it('downloads a corrected history again after a sync that could neither list it as pending nor finish', async () => {
  installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
  const setItem = jest.mocked(AsyncStorage.setItem);
  const write = setItem.getMockImplementation()!;
  const resultsBefore = storedItem(liftingResultsStorageKey(meet));
  const failing = new Set(['@meet_history_pending_v1', 'meetcal_offline_store', '@meet_package_etag_v1']);
  setItem.mockImplementation((key, value) => {
    const isBeforeResults = key === 'meetcal_offline_store' && storedItem(liftingResultsStorageKey(meet)) === resultsBefore;
    return !isBeforeResults && failing.delete(key) ? Promise.reject(new Error('disk')) : write(key, value);
  });
  await expect(prefetchMeetData(meet)).rejects.toThrow('meet_package');
  expect([...failing]).toEqual([]);
  await prefetchMeetData(meet);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
  expect(await getMeetLiftingResults(meet)).toMatchObject([{ total: 146 }]);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 146 }]);
});

it('downloads every history again when the pending list is damaged', async () => {
  storeItem('@meet_history_pending_v1', '{');
  installMeetServer({ packageForMeet: () => ({ etag: '"143"' }), history: () => [result(147)] });
  await prefetchMeetData(meet);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 147 }]);
  expect(storedItem('@meet_history_pending_v1')).not.toBe('{');
});

it('leaves no separate copy beside a package after a late roster or a failed removal', async () => {
  await storeAsShippedBuild();
  const { athletes } = await getMeetData(meet);
  await whileRemovalsFail([scheduleStorageKey(meet)], () => prefetchMeetData(meet));
  expect(storedItem(scheduleStorageKey(meet))).toBeDefined();
  expect(await saveMeetAthletes(meet, athletes)).toBe(false);
  installMeetServer({ packageForMeet: () => ({ etag: '"143"' }) });
  await prefetchMeetData(meet);
  expect(storedItem(scheduleStorageKey(meet))).toBeUndefined();
  expect(storedItem(athletesStorageKey(meet))).toBeUndefined();
});

it('reads an untimed roster again when the schedule published its times in between', async () => {
  const untimed = publicRoster(143).map((row) => ({ ...row, date: null, start_time: null, weigh_in_time: null }));
  const answers = [untimed];
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => answers.shift() ?? publicRoster(146) });
  await prefetchCriticalMeetData(meet);
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});

it.each([
  ['session number', { session_id: 0 }],
  ['date', { date: '' }],
])('keeps the stored package when a refreshed schedule has a row without a %s', async (_case, damage) => {
  const syncedAt = await getDownloadSyncTime(meet);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const schedule = [...publicSchedule(146), { ...publicSchedule(146)[0], platform: 'Red', ...damage }];
  installMeetServer({ schedule: () => schedule, roster: () => publicRoster(146) });
  await prefetchCriticalMeetData(meet).catch(() => undefined);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
  expect(await getDownloadSyncTime(meet)).toBe(syncedAt);
});

it.each([
  ['the package', () => prefetchMeetData(meet)],
  ['the public reads', () => prefetchCriticalMeetData(meet)],
])('leaves a shipped roster alone when it cannot be read while %s has none', async (_case, refreshed) => {
  await storeAsShippedBuild();
  const roster = storedItem(athletesStorageKey(meet));
  installMeetServer({
    packageForMeet: () => taggedPackage([], '"empty"', { schedule: packagedSchedule(146), athletes: [], meet_results: [] }),
    schedule: () => publicSchedule(146),
    roster: () => [],
  });
  await whileUnreadable(athletesStorageKey(meet), () => refreshed().catch(() => undefined));
  expect(storedItem(athletesStorageKey(meet))).toBe(roster);
  expect(await snapshot()).toEqual(['9:00 AM', 143, 143]);
});

it('syncs once more when the connection came back during a sync that then failed', async () => {
  const answer = deferred<ReturnType<typeof fixture>>();
  const failing = installMeetServer({ packageForMeet: () => answer.promise, schedule: refused, roster: refused, plainRoster: refused }, { retryReads: false });
  const manager = new SyncManager(meet);
  manager.start();
  try {
    const reconnect = jest.mocked(onReconnect).mock.calls.at(-1)?.[0];
    const syncing = promised(manager.syncIfNeeded()).catch((error: unknown) => error);
    await until(() => failing.packageTags().length === 1);
    reconnect?.();
    const server = installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)], schedule: refused, roster: refused, plainRoster: refused }, { retryReads: false });
    answer.reject(new TypeError('Network request failed'));
    expect(await syncing).toBeInstanceOf(Error);
    await until(() => server.historyBatches().length === 1);
    await flushEffects();
    expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
    expect(server.packageTags()).toHaveLength(1);
  } finally {
    manager.stopSync();
  }
});

it.each([
  ['once, and not again when that sync fails too', () => {}, 2],
  ['not at all once the sync was stopped', (manager: SyncManager) => manager.stopSync(), 1],
])('answers a reconnect during a failing sync %s', async (_case, afterReconnect, syncs) => {
  const answer = deferred<ReturnType<typeof fixture>>();
  const server = installMeetServer({ packageForMeet: () => answer.promise, schedule: refused, roster: refused, plainRoster: refused }, { retryReads: false });
  const manager = new SyncManager(meet);
  manager.start();
  try {
    const syncing = promised(manager.syncIfNeeded()).catch((error: unknown) => error);
    await until(() => server.packageTags().length === 1);
    jest.mocked(onReconnect).mock.calls.at(-1)?.[0]();
    afterReconnect(manager);
    answer.reject(new TypeError('Network request failed'));
    expect(await syncing).toBeInstanceOf(Error);
    for (let turn = 0; turn < 5; turn += 1) await flushEffects();
    expect(server.packageTags()).toHaveLength(syncs);
  } finally {
    manager.stopSync();
  }
});

it('calls a browsed roster current again after a first download stopped before its package was written', async () => {
  const browsed = 'Browsed Open';
  installMeetServer({ schedule: () => publicSchedule(143), roster: () => publicRoster(143), packageForMeet: () => fixture(143), history: () => [result(143)] });
  await prefetchCriticalMeetData(browsed);
  storeItem('meetcal_offline_store', JSON.stringify({ meets: { [browsed]: { lastSyncTime: 2_000, athletesSyncedAt: 1_000, packageSyncedAt: 0 } } }));
  expect(await getMeetData(browsed)).toMatchObject({ lastSyncTime: 0, athletesSyncedAt: 0 });
  await prefetchCriticalMeetData(browsed);
  const { lastSyncTime, athletesSyncedAt } = await getMeetData(browsed);
  expect(Math.min(lastSyncTime, athletesSyncedAt)).toBeGreaterThan(2_000);
});

it('fills the selected meet again when Clear Cache cancels its warm-up', async () => {
  const browsed = 'Browsed Open';
  const early = deferred<void>();
  const slow = installMeetServer({
    schedule: async () => early.promise.then(() => publicSchedule(143)),
    roster: async () => early.promise.then(() => publicRoster(143)),
  }, { retryReads: false });
  const warming = prefetchCriticalMeetData(browsed);
  await until(() => slow.asked().length >= 2);
  await clearAllAthleteHistory();
  const refilling = prefetchCriticalMeetData(browsed);
  early.resolve();
  expect([await warming, await refilling]).toEqual([false, true]);
  const { schedule, athletes } = await getMeetData(browsed);
  expect([schedule?.length, athletes.length]).toEqual([1, 1]);
});

it('does not call a shipped download synced after checking only its schedule', async () => {
  installMeetServer({ schedule: () => publicSchedule(143), roster: () => publicRoster(143) });
  await prefetchCriticalMeetData(meet);
  await storeAsShippedBuild();
  installMeetServer({ packageForMeet: withoutPass, schedule: () => publicSchedule(143), roster: refused, plainRoster: refused }, { retryReads: false });
  await promised(new SyncManager(meet).syncIfNeeded()).catch(() => undefined);
  expect(await getDownloadSyncTime(meet)).toBe(2_000);
});

it('leaves the newer schedule on the Schedule tab when an older answer lands after a sync', async () => {
  const { early, scheduleTab } = await scheduleTabStillLoading(meet);
  await act(() => prefetchMeetData(meet));
  early.resolve(publicSchedule(143));
  await flushEffects();
  expect(scheduleTab.current.schedule[0]?.sessions[0]?.startTime).toBe('11:00 AM');
});

it.each([
  ['shipped roster', storeAsShippedBuild, () => athletesStorageKey(meet)],
  ['package', async () => {}, () => packageStorageKey(meet)],
])('removes a download whose %s storage cannot read', async (_case, prepare, unreadable) => {
  await prepare();
  await whileUnreadable(unreadable(), () => clearMeetData(meet));
  expect(await isMeetExplicitlyDownloaded(meet)).toBe(false);
  expect(await snapshot()).toEqual([undefined, undefined, undefined]);
  expect(await getAllCachedLiftingResultsForAthlete(name)).toMatchObject([{ total: 143 }]);
});

it('loads the Schedule tab once a clear that overlapped its first request has finished', async () => {
  const picked = 'Picked Open';
  const { early, server, scheduleTab } = await scheduleTabStillLoading(picked);
  const held = deferred<void>();
  const clearing = promised(withMeetClear(picked, Effect.promise(() => held.promise)));
  early.resolve(publicSchedule(143));
  await flushEffects();
  expect(server.asked()).toEqual(['meets:schedule']);
  held.resolve();
  await clearing;
  await flushEffects();
  expect(scheduleTab.current).toMatchObject({ loadError: null, schedule: [{ sessions: [{ startTime: '11:00 AM' }] }] });
  expect(storedItem(scheduleStorageKey(picked))).toBeUndefined();
});

it('shows a schedule that arrives while a first download fails to be written', async () => {
  const browsed = 'Browsed Open';
  const { early, scheduleTab } = await scheduleTabStillLoading(browsed);
  failNextWriteOf(packageStorageKey(browsed), 'disk');
  await expect(downloadMeetForOffline({ name: browsed })).rejects.toThrow('meet_package');
  early.resolve(publicSchedule(146));
  await flushEffects();
  await flushEffects();
  expect(scheduleTab.current.schedule).toHaveLength(1);
});

it('syncs on a reconnect after a failed sync that the timer started a little early', async () => {
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  const manager = new SyncManager(meet);
  installMeetServer({ packageForMeet: () => fixture(143), history: () => [result(143)] });
  manager.start();
  try {
    await promised(manager.syncIfNeeded());
    clock.mockReturnValue(now + 280_000);
    installMeetServer({ packageForMeet: refused, schedule: refused, roster: refused, plainRoster: refused }, { retryReads: false });
    await expect(promised(manager.syncIfNeeded())).rejects.toThrow();
    const server = installMeetServer({ packageForMeet: () => fixture(146), history: () => [result(146)] });
    jest.mocked(onReconnect).mock.calls.at(-1)?.[0]();
    await until(() => server.packageTags().length === 1);
  } finally {
    manager.stopSync();
  }
});

it('stays synced when the package has a year best without a name', async () => {
  const best = { best_snatch: 60, best_cj: 80, best_total: 140 };
  installMeetServer({
    packageForMeet: () => taggedPackage([name], '"blank"', {
      athletes: [{ ...athleteRow, name, session_number: 1 }], schedule: packagedSchedule(143), meet_results: [], year_bests: [{ name: ' ', ...best }, { name, ...best }],
    }),
    history: () => [result(143)],
  });
  await prefetchMeetData(meet);
  expect(await getDownloadSyncTime(meet)).toBeGreaterThan(0);
});

it.each([
  ['downloaded', async () => {}],
  ['browsed', async () => {
    await clearMeetData(meet);
    installMeetServer({ schedule: () => publicSchedule(143) });
    await promised(scheduleResource.revalidate(meet));
  }],
])('does not write back the schedule on screen when its %s meet is removed during a refresh, until it is refreshed again', async (_case, prepare) => {
  await prepare();
  installMeetServer({ schedule: () => publicSchedule(143), roster: () => publicRoster(143) });
  const scheduleTab = renderHook(() => useScheduleData(meet));
  await flushEffects();
  const early = deferred<ReturnType<typeof publicSchedule>>();
  const answers = [early.promise];
  installMeetServer({ schedule: () => answers.shift() ?? publicSchedule(143), roster: () => publicRoster(143) });
  act(() => void scheduleTab.current.refreshSchedule());
  await flushEffects();
  await clearMeetData(meet);
  early.resolve(publicSchedule(143));
  await flushEffects();
  await flushEffects();
  expect(scheduleTab.current.schedule).toHaveLength(1);
  expect(await snapshot()).toEqual([undefined, undefined, undefined]);
  await act(() => scheduleTab.current.refreshSchedule());
  expect((await snapshot())[0]).toBe('9:00 AM');
});

it('syncs again on the next reconnect when a clear overtook the sync of a browsed meet', async () => {
  const { early, server } = await scheduleTabStillLoading('Browsed Open');
  const manager = new SyncManager('Browsed Open');
  manager.start();
  try {
    const syncing = promised(manager.syncIfNeeded());
    await flushEffects();
    await clearMeetData('Browsed Open');
    early.resolve(publicSchedule(143));
    await syncing;
    const asked = server.asked().length;
    jest.mocked(onReconnect).mock.calls.at(-1)?.[0]();
    await until(() => storedItem(scheduleStorageKey('Browsed Open')) !== undefined);
    expect(server.asked().length).toBeGreaterThan(asked);
  } finally {
    manager.stopSync();
  }
});

it('does not store a schedule whose refresh was still reading storage when its meet was removed', async () => {
  const browsed = 'Browsed Open';
  installMeetServer({ schedule: () => publicSchedule(143) });
  await promised(scheduleResource.revalidate(browsed));
  installMeetServer({ schedule: () => publicSchedule(146) });
  const refreshing = promised(scheduleResource.revalidate(browsed));
  await clearMeetData(browsed);
  expect((await refreshing).data[0]?.sessions[0]?.startTime).toBe('11:00 AM');
  expect(storedItem(scheduleStorageKey(browsed))).toBeUndefined();
});

it('does not store a roster handed over just before its meet was removed', async () => {
  const browsed = 'Browsed Open';
  const { athletes } = await getMeetData(meet);
  const saving = meetAthletesSaved(browsed, athletes);
  await clearMeetData(browsed);
  expect(await Effect.runPromise(saving)).toBe(false);
  expect(storedItem(athletesStorageKey(browsed))).toBeUndefined();
});

it('stops loading the Start List when its schedule read hits a bug while the list of downloads cannot be read', async () => {
  const browsed = 'Browsed Open';
  installMeetServer({ roster: () => publicRoster(143) }, { retryReads: false });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(meetsApi, 'meetSchedule').mockReturnValue(Effect.die(new TypeError('bug')));
  await whileUnreadable('meetcal_explicit_meet_downloads', async () => {
    const startList = renderHook(() => useStartListData(browsed));
    await flushEffects();
    await flushEffects();
    expect([startList.current.loading, startList.current.loadFailure]).toEqual([false, 'error']);
  });
});

it('asks for a session again when its meet is removed while the first request is on its way', async () => {
  const browsed = 'Browsed Open';
  const early = deferred<ReturnType<typeof publicRoster>>();
  installMeetServer({ roster: () => early.promise }, { retryReads: false });
  const session = renderHook(() => useSessionAthletes(browsed, 1, 'Blue'));
  await flushEffects();
  await act(() => clearMeetData(browsed));
  let refreshed = Promise.resolve(false);
  act(() => {
    refreshed = session.current.refreshAthletes();
  });
  await flushEffects();
  await act(async () => {
    early.resolve(publicRoster(143));
    await refreshed;
  });
  await flushEffects();
  expect(session.current.athletes).toHaveLength(1);
  expect(session.current.loadError).toBeNull();
});

it('shows the session from the package when an older copy of the session is still stored', async () => {
  const [entry] = await getSessionAthletesFromMeetCache(meet, 1, 'Blue');
  storeItem(getSessionAthletesKey(meet, 1, 'Blue'), JSON.stringify([{ ...entry, entryTotal: 120 }]));
  expect(await getSessionAthletesFromMeetCache(meet, 1, 'Blue')).toMatchObject([{ entryTotal: 143 }]);
});

it.each(['before it starts', 'during the download'])('stores nothing for a meet removed %s while its sync waits for the connection', async (moment) => {
  const connected = deferred<boolean>();
  const answer = deferred<ReturnType<typeof fixture>>();
  const server = installMeetServer({ packageForMeet: () => answer.promise, schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
  const isDownloading = moment === 'during the download';
  if (isDownloading) mockIsNetworkAvailable.mockResolvedValueOnce(true);
  mockIsNetworkAvailable.mockReturnValue(connected.promise);
  try {
    const syncing = promised(new SyncManager(meet).syncIfNeeded()).catch(() => undefined);
    if (isDownloading) await until(() => server.packageTags().length === 1);
    const removing = clearMeetData(meet);
    answer.resolve(fixture(146));
    await removing;
    connected.resolve(true);
    await syncing;
  } finally {
    mockIsNetworkAvailable.mockResolvedValue(true);
  }
  expect(storedKeys().filter((key) => key.includes('schedule') || key.includes('athletes_'))).toEqual([]);
  expect(await snapshot()).toEqual([undefined, undefined, undefined]);
});

it('syncs the schedule and roster of a package together when the meet is missing from the list of downloads', async () => {
  removeStoredItem('meetcal_explicit_meet_downloads');
  installMeetServer({ schedule: () => publicSchedule(146), roster: () => publicRoster(146) }, { retryReads: false });
  await promised(new SyncManager(meet).syncIfNeeded());
  expect(await snapshot()).toEqual(['11:00 AM', 146, 146]);
});
