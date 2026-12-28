import * as Effect from 'effect/Effect';
import * as AtomRegistry from 'effect/reactivity/AtomRegistry';

import { setApiTransportForTests } from '@/test-support/promised-transport';
import { meetDownloaded } from '@/lib/database/offline-datasets';
import { captureClearEpoch } from '@/lib/database/offline-clears';
import { describeOfflineRefresh, offlineDownloadsRefreshed } from '@/lib/database/offline-refresh';
import { meetDataCleared } from '@/lib/database/meet-data-clears';
import { withDownloadDates } from '@/lib/database/meet-downloads-registry';
import { liveEndDates, meetsListSaved } from '@/lib/database/meets-list-cache';
import { promised } from '@/test-support/promising';
import { offlineData, savedDownloadsRefreshed } from '@/lib/offline-data';
import { installMeetServer, taggedPackage } from '@/test-support/meet-server';
import { makeEndedMeet, makeMeet } from '@/test-support/meets';
import { clearExpiredDownloadedMeets, getExplicitMeetDownloadEntries, markMeetExplicitlyDownloaded, savePackageEtag, setCachedMeets } from '@/test-support/promised';
import { clearStorage, failNextWriteOf, storeItem } from '@/test-support/stored';
import { storeSchedule } from '@/test-support/stored-schedule';
import { subscribeTestUser } from '@/test-support/subscriber';
import { getMeetDownloadId } from '@/utils/offline';

let mockNow: Date | null;
let mockOnClock: (() => Promise<void>) | null;

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));
jest.mock('@/lib/api/server-clock', () => ({
  ...jest.requireActual('@/lib/api/server-clock'),
  ...jest.requireActual<typeof import('@/test-support/mocked-clock')>('@/test-support/mocked-clock').mockedServerClock(
    () => mockNow, async () => mockOnClock?.(),
  ),
}));

beforeEach(() => {
  mockNow = new Date('2026-06-20T12:00:00Z');
  mockOnClock = null;
  clearStorage();
  subscribeTestUser();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  installMeetServer();
});

afterEach(() => {
  jest.restoreAllMocks();
  setApiTransportForTests(null);
});

it.each(['{damaged', ''])('shows and refreshes a saved package when the list of downloads contains %j', async (damaged) => {
  const meet = makeMeet('Meet A');
  await promised(meetDownloaded(meet));
  storeItem('meetcal_explicit_meet_downloads', damaged);
  const registry = AtomRegistry.make();
  const { view, loaded } = offlineData();
  const close = registry.mount(view);
  await promised(loaded([meet]).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry)));
  const row = registry.get(view).downloadStatuses[getMeetDownloadId(meet.name)];
  close();
  expect(row?.isDownloaded).toBe(true);
  expect(row?.lastSynced).toBeGreaterThan(0);

  await expect(promised(savedDownloadsRefreshed(() => [meet]))).resolves.toMatchObject({ refreshed: [meet.name], failed: [] });
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
});

it('refreshes a saved meet missing from the list, preserving its end date and skipping ended meets', async () => {
  await markMeetExplicitlyDownloaded('Missing', true, { endDate: '2026-06-30' });
  await markMeetExplicitlyDownloaded('Over', true, { endDate: '2026-05-21' });

  await expect(promised(savedDownloadsRefreshed(() => []))).resolves.toMatchObject({ refreshed: ['Missing'], failed: [] });
  await expect(getExplicitMeetDownloadEntries()).resolves.toContainEqual({ meet: 'Missing', endDate: '2026-06-30' });
});

it('reports an incomplete refresh when expiry cancels a queued download but the meet is kept', async () => {
  const meet = makeMeet('Delayed');
  await markMeetExplicitlyDownloaded(meet.name, true, { endDate: meet.dates.end });
  const download = meetDataCleared(meet.name, { canRemove: () => false }).pipe(Effect.asVoid);
  const refreshed = await promised(offlineDownloadsRefreshed(
    [{ id: 'standards', title: 'Standards', download }], [{ name: meet.name }], captureClearEpoch(),
  ));
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
  expect(refreshed).toMatchObject({ refreshed: ['Standards'], failed: [meet.name] });
  expect(describeOfflineRefresh(refreshed).title).toBe('Refresh Incomplete');
});

it('never saves an incomplete recovered schedule as an expiry date while the clock is unavailable', async () => {
  mockNow = null;
  await savePackageEtag('Recovered', '"old"');
  await storeSchedule('Recovered', [{ date: 'Sunday, May 31', fullDate: '2026-05-31', sessions: [] }]);
  storeItem('meetcal_explicit_meet_downloads', '{damaged');
  await expect(promised(savedDownloadsRefreshed(() => [makeMeet('Other')]))).resolves.toMatchObject({ refreshed: ['Recovered'] });
  mockNow = new Date('2026-06-20T12:00:00Z');
  await clearExpiredDownloadedMeets();
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: 'Recovered' }]);
});

it.each([
  ['refresh', '2026-07-20'],
  ['refresh', ''],
  ['first', '2026-07-20'],
  ['first', ''],
] as const)('keeps the new date during a %s download after listing %j and then omitting the meet', async (action, end) => {
  const meet = makeMeet('Moved');
  let live = [meet];
  installMeetServer({
    packageForMeet: async () => {
      live = [{ ...meet, dates: { start: '2026-07-18', end } }];
      await promised(withDownloadDates(live, meetsListSaved(live)));
      live = [makeMeet('Other')];
      await promised(withDownloadDates(live, meetsListSaved(live)));
      return taggedPackage([]);
    },
  });
  if (action === 'first') {
    await promised(meetDownloaded({ name: meet.name, endDate: meet.dates.end, currentDates: liveEndDates(() => live) }));
  } else {
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: meet.dates.end });
    await expect(promised(savedDownloadsRefreshed(() => live))).resolves.toMatchObject({ refreshed: [meet.name] });
  }
  mockNow = new Date('2026-06-25T12:00:00Z');
  await clearExpiredDownloadedMeets(() => live);
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: end || undefined }]);
});

it('keeps a postponement visible only in memory if a later list omits it during refresh', async () => {
  const meet = makeMeet('Postponed');
  await markMeetExplicitlyDownloaded(meet.name, true, { endDate: meet.dates.end });
  await promised(withDownloadDates([meet], meetsListSaved([meet])));
  let live = [{ ...meet, dates: { start: '2026-07-18', end: '2026-07-20' } }];
  installMeetServer({
    packageForMeet: () => {
      live = [makeMeet('Other')];
      return taggedPackage([]);
    },
  });
  await expect(promised(savedDownloadsRefreshed(() => live))).resolves.toMatchObject({ refreshed: [meet.name] });
  mockNow = new Date('2026-06-25T12:00:00Z');
  await clearExpiredDownloadedMeets();
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: '2026-07-20' }]);
});

it.each(['clock', 'prefetch'])('keeps an unpersisted live date when the next list omits it during %s', async (step) => {
  const old = makeEndedMeet('Delayed');
  await markMeetExplicitlyDownloaded(old.name, true, { endDate: old.dates.end });
  await setCachedMeets([old]);
  const postponed = makeMeet(old.name);
  let live = [postponed];
  failNextWriteOf('meetcal_explicit_meet_downloads');
  await expect(promised(withDownloadDates(live, meetsListSaved(live)))).rejects.toThrow();
  const omit = async () => {
    live = [makeMeet('Other')];
    await promised(withDownloadDates(live, meetsListSaved(live)));
  };
  if (step === 'clock') mockOnClock = omit;
  installMeetServer({
    packageForMeet: async () => {
      if (step === 'prefetch') await omit();
      return taggedPackage([]);
    },
  });
  await expect(promised(savedDownloadsRefreshed(() => live))).resolves.toMatchObject({ refreshed: [old.name] });
  mockOnClock = null;
  await clearExpiredDownloadedMeets();
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: old.name, endDate: postponed.dates.end }]);
});

it('remembers the saved postponement selected over an older listing when the network omits it', async () => {
  const meet = makeMeet('Postponed');
  await markMeetExplicitlyDownloaded(meet.name, true, { endDate: meet.dates.end });
  await setCachedMeets([makeEndedMeet(meet.name)]);
  await expect(promised(savedDownloadsRefreshed(() => [makeMeet('Other')]))).resolves.toMatchObject({ refreshed: [meet.name] });
  await clearExpiredDownloadedMeets();
  await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: meet.name, endDate: meet.dates.end }]);
});

it.each(['offline', 'omitted'])('keeps an unknown end date through a refresh when the next list is %s', async (source) => {
  const live = makeMeet('Postponed');
  live.dates.end = '';
  await markMeetExplicitlyDownloaded(live.name, true, { endDate: '2026-05-31' });
  await setCachedMeets([makeEndedMeet(live.name)]);
  await clearExpiredDownloadedMeets(() => [live]);
  await expect(promised(savedDownloadsRefreshed(() => [live]))).resolves.toMatchObject({ refreshed: [live.name], failed: [] });
  await clearExpiredDownloadedMeets(() => source === 'omitted' ? [makeMeet('Other')] : null);
  await expect(getExplicitMeetDownloadEntries()).resolves.toContainEqual(expect.objectContaining({ meet: live.name }));
});

it('uses a changed date from the meet list to decide which downloads have ended', async () => {
  await markMeetExplicitlyDownloaded('Extended', true, { endDate: '2026-05-31' });
  await markMeetExplicitlyDownloaded('Over', true, { endDate: '2026-06-30' });

  await expect(promised(savedDownloadsRefreshed(() => [makeMeet('Extended'), makeEndedMeet('Over')]))).resolves.toMatchObject({
    refreshed: ['Extended'],
    failed: [],
  });
});
