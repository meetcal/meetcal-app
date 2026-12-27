import * as Effect from 'effect/Effect';
import * as AtomRegistry from 'effect/reactivity/AtomRegistry';

import { setApiTransportForTests } from '@/lib/api/transport';
import { meetDownloaded } from '@/lib/database/offline-datasets';
import { promised } from '@/lib/effects';
import { offlineData, savedDownloadsRefreshed } from '@/lib/offline-data';
import { installMeetServer } from '@/test-support/meet-server';
import { makeEndedMeet, makeMeet } from '@/test-support/meets';
import { clearExpiredDownloadedMeets, getExplicitMeetDownloadEntries, markMeetExplicitlyDownloaded, setCachedMeets } from '@/test-support/promised';
import { clearStorage, storeItem } from '@/test-support/stored';
import { subscribeTestUser } from '@/test-support/subscriber';
import { getMeetDownloadId } from '@/utils/offline';

jest.mock('@/lib/networkUtils', () => ({ isNetworkAvailable: async () => true }));
jest.mock('@/lib/api/server-clock', () => ({
  ...jest.requireActual('@/lib/api/server-clock'),
  ...jest.requireActual<typeof import('@/test-support/mocked-clock')>('@/test-support/mocked-clock').mockedServerClock(() => new Date('2026-06-20T12:00:00Z')),
}));

beforeEach(() => {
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
