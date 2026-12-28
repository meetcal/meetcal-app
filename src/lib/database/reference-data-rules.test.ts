import { mockIsNetworkAvailable } from '@/test-support/mocked-network';
import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { adaptiveRecordsResource, adaptiveRecordsDownloaded } from '@/lib/database/fetch-adaptive-records';
import { clubMeetsResource, clubMeetStatsResource, clubsResource } from '@/lib/database/fetch-club-stats';
import { nationalRankingsResource } from '@/lib/database/fetch-national-rankings';
import {
  qualifyingTotalsDownloaded,
  qualifyingTotalCategoriesResource,
  qualifyingTotalsForEventResource,
  qualifyingTotalsResource,
} from '@/lib/database/fetch-qualifying-totals';
import { recordsDownloaded, federationRecordsResource, ageGroupsOfFederation, recordFederations } from '@/lib/database/fetch-records';
import { standardsDownloaded, standardsResource } from '@/lib/database/fetch-standards';
import { wsoRecordsDownloaded, ageGroupsOfWso, wsoListResource, wsoRecordsResource } from '@/lib/database/fetch-wso-records';
import { intlRankingsDownloaded, intlRankingsResource } from '@/lib/database/fetchIntlRankings';
import { OFFLINE_CACHE_KEYS } from '@/lib/database/offline-cache';
import { isOfflineError } from '@/lib/database/tagged-read';
import { isolateApiTests } from '@/test-support/api-test-state';
import { answer, installTransport } from '@/test-support/recording-transport';
import { clearStorage, storedKeys, storeItem } from '@/test-support/stored';
import { subscribeTestUser } from '@/test-support/subscriber';
import { promised } from '@/test-support/promising';

jest.mock('@/lib/networkUtils', () => ({ ...jest.requireActual('@/lib/networkUtils'), networkAvailable: jest.requireActual('@/test-support/mocked-network').networkAvailable }));

isolateApiTests();

beforeEach(() => {
  subscribeTestUser();
  clearStorage();
  mockIsNetworkAvailable.mockResolvedValue(true);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

const EVENT = 'Nationals';

const refreshes = {
  records: () => promised(federationRecordsResource.revalidate('USAW')),
  standards: () => promised(standardsResource.revalidate()),
  'WSO records': () => promised(wsoRecordsResource.revalidate('Ohio', 'Senior', 'Men')),
  'WSO list': () => promised(wsoListResource.revalidate()),
  'adaptive records': () => promised(adaptiveRecordsResource.revalidate()),
  'international rankings': () => promised(intlRankingsResource.revalidate()),
  'qualifying totals': () => promised(qualifyingTotalsResource.revalidate()),
  "an event's qualifying totals": () => promised(qualifyingTotalsForEventResource.revalidate(EVENT)),
  'qualifying total categories': () => promised(qualifyingTotalCategoriesResource.revalidate()),
  clubs: () => promised(clubsResource.revalidate()),
  "a club's meets": () => promised(clubMeetsResource.revalidate('Club A')),
  "a club's meet stats": () => promised(clubMeetStatsResource.revalidate('Club A', 'Meet A')),
};

const downloads = {
  'the records download': () => promised(recordsDownloaded),
  'the standards download': () => promised(standardsDownloaded),
  'the WSO records download': () => promised(wsoRecordsDownloaded),
  'the adaptive records download': () => promised(adaptiveRecordsDownloaded),
  'the international rankings download': () => promised(intlRankingsDownloaded),
  'the qualifying totals download': () => promised(qualifyingTotalsDownloaded),
  'the age groups of a federation': () => promised(ageGroupsOfFederation('USAW')),
  'the record federations': () => promised(recordFederations),
};

describe('without a connection', () => {
  it.each<[string, () => Promise<unknown>]>([...Object.entries(refreshes), ...Object.entries(downloads)])(
    '%s fails as offline and sends nothing',
    async (_name, read) => {
      mockIsNetworkAvailable.mockResolvedValue(false);
      const { transport } = installTransport(answer([]));

      expect(isOfflineError(await read().catch((error: unknown) => error))).toBe(true);
      expect(transport).not.toHaveBeenCalled();
    },
  );
});

describe('a read that asks without checking the connection first', () => {
  it.each<[string, () => Promise<unknown>, unknown]>([
    ['national rankings', () => promised(nationalRankingsResource.revalidate("Open Men's 89kg")), []],
    ["a WSO's age groups", () => promised(ageGroupsOfWso('Ohio')), ['Senior']],
  ])('is %s', async (_name, read, body) => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    const { dataCalls } = installTransport(answer(body));

    await read();
    expect(dataCalls()).toHaveLength(1);
  });
});

describe('an empty answer', () => {
  it.each<keyof typeof refreshes>([
    'standards',
    'WSO list',
    'adaptive records',
    'international rankings',
    'qualifying totals',
    "an event's qualifying totals",
    'qualifying total categories',
  ])('is not stored for %s', async (name) => {
    installTransport(answer([]));
    await refreshes[name]();
    expect(storedKeys()).toEqual([]);
  });

  it('gives no record federations to show', async () => {
    installTransport(answer([]));
    await expect(promised(recordFederations)).rejects.toThrow('Records table returned no federations');
  });

  it('is no age groups when no federation is chosen, without asking', async () => {
    const { transport } = installTransport(answer([]));
    await expect(promised(ageGroupsOfFederation(''))).resolves.toEqual([]);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('an empty stored copy counts as nothing stored', () => {
  const list = (data: unknown) => JSON.stringify({ data, lastSynced: 5 });

  it.each([
    ['the browsed WSO list', OFFLINE_CACHE_KEYS.wsoList, [], () => promised(wsoListResource.loadCached())],
    ['the downloaded WSO records', OFFLINE_CACHE_KEYS.wsoRecords, {}, () => promised(wsoListResource.loadCached())],
    ['the downloaded qualifying totals', OFFLINE_CACHE_KEYS.qualifyingTotals, {}, () => promised(qualifyingTotalCategoriesResource.loadCached())],
  ])('for %s', async (_name, key, data, readStored: () => Promise<unknown>) => {
    storeItem(key, list(data));
    await expect(readStored()).resolves.toBeNull();
  });
});

it('offers the events and age groups of downloaded qualifying totals that were never browsed', async () => {
  const data = { [EVENT]: { Senior: { Men: { '89kg': 300 }, Women: {} } } };
  storeItem(OFFLINE_CACHE_KEYS.qualifyingTotals, JSON.stringify({ data, lastSynced: 5 }));

  await expect(promised(qualifyingTotalCategoriesResource.loadCached())).resolves.toEqual({
    data: { events: [EVENT], ageGroupsByEvent: { [EVENT]: ['Senior'] } },
    lastUpdatedAt: 5,
  });
});

describe('the version tag of a stored copy', () => {
  const row = {
    event_name: EVENT,
    age_category: 'Senior',
    gender: 'Men',
    weight_class: '89kg',
    record_type: 'USAW',
    qualifying_total: 300,
    snatch_record: 1,
    cj_record: 2,
    total_record: 3,
    standard_a: 2,
    standard_b: 1,
    meet: 'Worlds',
    ranking: 1,
    rank: 1,
    name: 'Athlete A',
    total: 300,
    percent_a: 90,
  };

  it.each<[string, () => Promise<unknown>, unknown]>([
    ['records', refreshes.records, [row]],
    ['standards', refreshes.standards, [row]],
    ['WSO records', refreshes['WSO records'], [row]],
    ['the WSO list', refreshes['WSO list'], ['Ohio']],
    ['international rankings', refreshes['international rankings'], [row]],
    ['qualifying totals', refreshes['qualifying totals'], [row]],
    ["an event's qualifying totals", refreshes["an event's qualifying totals"], [row]],
    ['national rankings', () => promised(nationalRankingsResource.revalidate("Open Men's 89kg")), [row]],
    ['clubs', refreshes.clubs, ['Club A']],
  ])('is sent with the next request for %s after a restart', async (_name, refresh, body) => {
    const { lastCall } = installTransport(answer(body, '"v1"'));
    await refresh();
    clearHttpValidatorCache();
    await refresh();
    expect(lastCall().args.ifNoneMatch).toBe('"v1"');
  });
});

it('says why the age groups could not be read when none are stored', async () => {
  const failure = new Error('refused');
  installTransport(() => {
    throw failure;
  });
  await expect(promised(ageGroupsOfFederation('USAW'))).rejects.toBe(failure);
  const [message, logged] = jest.mocked(console.error).mock.calls[0] ?? [];
  expect(message).toBe('Error fetching age groups for USAW:');
  expect(logged).toBe(failure);
});
