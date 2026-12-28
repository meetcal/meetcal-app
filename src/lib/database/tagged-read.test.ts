import { mockIsNetworkAvailable } from '@/test-support/mocked-network';
import * as Effect from 'effect/Effect';

import { promised } from '@/test-support/promising';
import { isOfflineError, newestOffline } from './tagged-read';
import { requireNetwork } from '@/test-support/promised';

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));

const entry = (data: string, lastUpdatedAt: number | null) => Effect.succeed({ data, lastUpdatedAt });

describe('newestOffline', () => {
  it.each([
    ['the later browsed copy', entry('download', 1), entry('browse', 2), 'browse'],
    ['the later download', entry('download', 2), entry('browse', 1), 'download'],
    ['the download on a tie', entry('download', 1), entry('browse', 1), 'download'],
    ['a dated browsed copy over an undated download', entry('download', null), entry('browse', 1), 'browse'],
    ['the only copy, downloaded', entry('download', 1), Effect.succeed(null), 'download'],
    ['the only copy, browsed', Effect.succeed(null), entry('browse', 1), 'browse'],
  ])('answers %s', async (_label, downloaded, browsed, expected) => {
    await expect(promised(newestOffline(downloaded, browsed))).resolves.toMatchObject({ data: expected });
  });

  it('answers nothing when neither copy exists', async () => {
    await expect(promised(newestOffline(Effect.succeed(null), Effect.succeed(null)))).resolves.toBeNull();
  });
});

describe('networkRequired', () => {
  it('fails offline with an error only isOfflineError recognizes', async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    const failure = await requireNetwork().catch((error: unknown) => error);
    expect(isOfflineError(failure)).toBe(true);
    expect(isOfflineError(new Error('Offline'))).toBe(false);
  });

  it('passes online', async () => {
    mockIsNetworkAvailable.mockResolvedValue(true);
    await expect(requireNetwork()).resolves.toBeUndefined();
  });
});
