import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { MeetCalApiError } from '@/lib/api/meetcal-api';
import { plainRoster, taggedRoster } from '@/lib/api/meets-api';
import { fetchRosterTagged } from '@/test-support/promised';

jest.mock('@/lib/api/meets-api', () => ({
  ...jest.requireActual('@/lib/api/meets-api'),
  taggedRoster: jest.fn(),
  plainRoster: jest.fn(),
}));
jest.mock('@/config/dev-mock-meet', () => ({
  ...jest.requireActual('@/config/dev-mock-meet'),
  isMockedMeet: () => jest.requireActual<typeof import('effect/Effect')>('effect/Effect').succeed(false),
}));

const MEET = 'Roster Meet' as MeetName;

beforeEach(() => jest.clearAllMocks());

it('shares one request between callers holding the same tag', async () => {
  jest.mocked(taggedRoster).mockReturnValue(Effect.succeed({ status: 'unchanged', tag: '"r1"' }));
  const [first, second] = await Promise.all([fetchRosterTagged(MEET, '"r1"'), fetchRosterTagged(MEET, '"r1"')]);
  expect(first).toEqual({ status: 'unchanged', tag: '"r1"' });
  expect(second).toBe(first);
  expect(taggedRoster).toHaveBeenCalledTimes(1);
});

it('asks separately for callers holding different tags', async () => {
  jest.mocked(taggedRoster).mockReturnValue(Effect.succeed({ status: 'unchanged', tag: '"r1"' }));
  await Promise.all([fetchRosterTagged(MEET, '"r1"'), fetchRosterTagged(MEET, null)]);
  expect(taggedRoster).toHaveBeenCalledTimes(2);
});

it('falls back to the plain roster, untagged, when the session roster fails', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(taggedRoster).mockReturnValue(Effect.fail(new MeetCalApiError('down', 503, '')));
  jest.mocked(plainRoster).mockReturnValue(Effect.succeed([]));
  await expect(fetchRosterTagged(MEET, '"r1"')).resolves.toEqual({ status: 'fresh', value: [], tag: null });
});
