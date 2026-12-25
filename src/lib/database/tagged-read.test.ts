import { isNetworkAvailable } from '@/lib/networkUtils';
import { isOfflineError, readNewestOffline, requireNetwork } from './tagged-read';

jest.mock('@/lib/networkUtils', () => ({ isNetworkAvailable: jest.fn() }));

const entry = (data: string, lastUpdatedAt: number | null) => Promise.resolve({ data, lastUpdatedAt });

describe('readNewestOffline', () => {
  it.each([
    ['the later browsed copy', entry('download', 1), entry('browse', 2), 'browse'],
    ['the later download', entry('download', 2), entry('browse', 1), 'download'],
    ['the download on a tie', entry('download', 1), entry('browse', 1), 'download'],
    ['a dated browsed copy over an undated download', entry('download', null), entry('browse', 1), 'browse'],
    ['the only copy, downloaded', entry('download', 1), Promise.resolve(null), 'download'],
    ['the only copy, browsed', Promise.resolve(null), entry('browse', 1), 'browse'],
  ])('answers %s', async (_label, downloaded, browsed, expected) => {
    await expect(readNewestOffline(downloaded, browsed)).resolves.toMatchObject({ data: expected });
  });

  it('answers nothing when neither copy exists', async () => {
    await expect(readNewestOffline(Promise.resolve(null), Promise.resolve(null))).resolves.toBeNull();
  });
});

describe('requireNetwork', () => {
  it('fails offline with an error only isOfflineError recognizes', async () => {
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);
    const failure = await requireNetwork().catch((error: unknown) => error);
    expect(isOfflineError(failure)).toBe(true);
    expect(isOfflineError(new Error('Offline'))).toBe(false);
  });

  it('passes online', async () => {
    jest.mocked(isNetworkAvailable).mockResolvedValue(true);
    await expect(requireNetwork()).resolves.toBeUndefined();
  });
});
