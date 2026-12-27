import { mockIsNetworkAvailable } from '@/test-support/mocked-network';
import { mapApiMeet, validateApiMeetDetails } from '@/lib/api/api-meet-mappers';
import { knownMeet } from '@/lib/database/meets-fetch';
import { MEETS_LIST_CACHE_KEY } from '@/lib/database/meets-list-cache';
import { isolateApiTests } from '@/test-support/api-test-state';
import { setCachedMeets } from '@/test-support/promised';
import { promising } from '@/test-support/promising';
import { answer, apiFailure, installTransport } from '@/test-support/recording-transport';
import { clearStorage, storeItem } from '@/test-support/stored';
import { meetRow } from '@/test-support/wire-rows';

jest.mock('@/lib/networkUtils', () => ({ ...jest.requireActual('@/lib/networkUtils'), networkAvailable: jest.requireActual('@/test-support/mocked-network').networkAvailable }));

isolateApiTests();

const fetchMeetByName = promising(knownMeet);

const NAME = 'Meet A';

const listed = () => mapApiMeet(validateApiMeetDetails(meetRow(NAME, 'Listed Hall')));

describe('knownMeet', () => {
  beforeEach(() => {
    clearStorage();
    mockIsNetworkAvailable.mockResolvedValue(true);
  });

  it('answers a listed meet without a request', async () => {
    await setCachedMeets([listed()]);
    const { transport } = installTransport(answer(meetRow(NAME)));

    await expect(fetchMeetByName(NAME)).resolves.toMatchObject({ venue: { name: 'Listed Hall' } });
    expect(transport).not.toHaveBeenCalled();
  });

  it('asks the server for a meet that is not listed', async () => {
    installTransport(answer(meetRow(NAME)));
    await expect(fetchMeetByName(NAME)).resolves.toMatchObject({ name: NAME, venue: { name: 'Hall' } });
  });

  it('asks the server when the listed meet has a time zone the app cannot use', async () => {
    storeItem(MEETS_LIST_CACHE_KEY, JSON.stringify([{ ...listed(), time: { ...listed().time, timeZoneIdentifier: 'Mars/Base' } }]));
    installTransport(answer(meetRow(NAME)));
    await expect(fetchMeetByName(NAME)).resolves.toMatchObject({ venue: { name: 'Hall' } });
  });

  it('answers no meet for an unlisted one without a connection, and asks nothing', async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    const { transport } = installTransport(answer(meetRow(NAME)));

    await expect(fetchMeetByName(NAME)).resolves.toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it('answers no meet when the server does not know it', async () => {
    installTransport(() => {
      throw apiFailure(404);
    });
    await expect(fetchMeetByName(NAME)).resolves.toBeNull();
  });

  it('answers no meet when the connection check itself breaks, and logs why', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const broken = new Error('no network module');
    mockIsNetworkAvailable.mockRejectedValue(broken);

    await expect(fetchMeetByName(NAME)).resolves.toBeNull();
    expect(error.mock.calls[0]?.[1]).toBe(broken);
    error.mockRestore();
  });

  it('looks in the list once more after a failed request, and logs the failure', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('refused');
    installTransport(async () => {
      await setCachedMeets([listed()]);
      throw failure;
    });

    await expect(fetchMeetByName(NAME)).resolves.toMatchObject({ venue: { name: 'Listed Hall' } });
    expect(error.mock.calls[0]?.[0]).toBe('Error in knownMeet:');
    expect(error.mock.calls[0]?.[1]).toBe(failure);
    error.mockRestore();
  });
});
