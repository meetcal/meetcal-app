import type { Meet } from '@/data/types/meet';
import { fetchApiMeetByName } from '@/lib/api/meets-api';
import { fetchMeetByName } from '@/lib/database/meets-fetch';
import { MEETS_LIST_CACHE_KEY, setCachedMeets } from '@/lib/database/meets-list-cache';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { clearStorage, storeItem } from '@/test-support/stored';

jest.mock('@/lib/networkUtils', () => ({ isNetworkAvailable: jest.fn() }));
jest.mock('@/lib/api/meets-api', () => ({ fetchApiMeetByName: jest.fn() }));

const meetNamed = (name: string, timeZoneIdentifier = 'America/Denver') =>
  ({ name, dates: { start: '2026-06-20', end: '2026-06-22' }, time: { timeZoneIdentifier } }) as Meet;

describe('fetchMeetByName', () => {
  beforeEach(async () => {
    await clearStorage();
    jest.mocked(isNetworkAvailable).mockReset().mockResolvedValue(true);
    jest.mocked(fetchApiMeetByName).mockReset().mockResolvedValue(null);
  });

  it('answers the stored meet of exactly that name without a request', async () => {
    await setCachedMeets([meetNamed('Test Open 2025', 'America/New_York'), meetNamed('Test Open')]);

    await expect(fetchMeetByName('Test Open')).resolves.toEqual(meetNamed('Test Open'));
    expect(fetchApiMeetByName).not.toHaveBeenCalled();
  });

  it('asks the server for a meet the stored list does not hold', async () => {
    await setCachedMeets([meetNamed('Another Meet')]);
    jest.mocked(fetchApiMeetByName).mockResolvedValue(meetNamed('Test Open'));

    await expect(fetchMeetByName('Test Open')).resolves.toEqual(meetNamed('Test Open'));
    expect(fetchApiMeetByName).toHaveBeenCalledWith('Test Open');
  });

  it('asks the server when the stored meet has a time zone the app cannot use', async () => {
    await storeItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meetNamed('Test Open', 'Mars/Base')]));
    jest.mocked(fetchApiMeetByName).mockResolvedValue(meetNamed('Test Open'));

    await expect(fetchMeetByName('Test Open')).resolves.toEqual(meetNamed('Test Open'));
  });

  it('sends nothing offline and answers no meet', async () => {
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);

    await expect(fetchMeetByName('Test Open')).resolves.toBeNull();
    expect(fetchApiMeetByName).not.toHaveBeenCalled();
  });

  it('logs a failed request, and answers the meet if the list arrived meanwhile', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('timed out');
    jest.mocked(fetchApiMeetByName).mockImplementation(async () => {
      await setCachedMeets([meetNamed('Test Open')]);
      throw failure;
    });

    await expect(fetchMeetByName('Test Open')).resolves.toEqual(meetNamed('Test Open'));
    expect(logged).toHaveBeenCalledWith('Error in fetchMeetByName:', failure);
    logged.mockRestore();
  });
});
