import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';
import { AppState } from 'react-native';

import { AGE_ANSWER_KEY, AGE_RECHECK_AFTER_MS, ageChecked, DECLINED_RECHECK_AFTER_MS } from '@/lib/age-check';
import { deviceAgeGroup } from '@/lib/known-age';
import { forgetKnownAge } from '@/test-support/known-age';
import { SPLASH_HOLD_MAX_MS } from '@/lib/startup-splash';
import { promised } from '@/test-support/promising';

const mockMustAsk = jest.fn<unknown, []>();
const mockAsk = jest.fn<unknown, []>();
jest.mock('@/lib/age-signal', () => {
  const { suspend } = jest.requireActual<typeof import('effect/Effect')>('effect/Effect');
  return { ageMustBeAsked: suspend(() => mockMustAsk() as never), ageAsked: suspend(() => mockAsk() as never) };
});

const NOW = Date.UTC(2027, 0, 5);
const stored = async (): Promise<unknown> => JSON.parse((await AsyncStorage.getItem(AGE_ANSWER_KEY)) ?? 'null');
const answeredBefore = (answer: object) => AsyncStorage.setItem(AGE_ANSWER_KEY, JSON.stringify({ group: null, askedAt: NOW, declined: false, ...answer }));
type Launch = Pick<typeof import('@/lib/age-check'), 'ageChecked'> & Pick<typeof import('@/lib/known-age'), 'deviceAgeAwaited' | 'deviceAgeGroup'>;
const isSettledIn = async ({ deviceAgeAwaited }: Launch) => {
  let settled = false;
  const waiting = Effect.runFork(deviceAgeAwaited.pipe(Effect.andThen(Effect.sync(() => void (settled = true)))));
  await jest.advanceTimersByTimeAsync(0);
  waiting.interruptUnsafe();
  return settled;
};
const onFreshLaunch = (check: (launch: Launch) => Promise<void>) =>
  jest.isolateModulesAsync(async () => {
    jest.requireActual<typeof import('react-native')>('react-native').AppState.currentState = 'active';
    const age = jest.requireActual<typeof import('@/lib/known-age')>('@/lib/known-age');
    const { ageChecked } = jest.requireActual<typeof import('@/lib/age-check')>('@/lib/age-check');
    await check({ ageChecked, deviceAgeAwaited: age.deviceAgeAwaited, deviceAgeGroup: age.deviceAgeGroup });
  });
const launch = async () => {
  forgetKnownAge();
  const checking = promised(ageChecked);
  await jest.advanceTimersByTimeAsync(SPLASH_HOLD_MAX_MS);
  await checking;
};

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW });
  await AsyncStorage.clear();
  jest.clearAllMocks();
  forgetKnownAge();
  AppState.currentState = 'active';
  mockMustAsk.mockReturnValue(Effect.succeed(true));
  mockAsk.mockReturnValue(Effect.succeed('13to17'));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('never asks where the law does not apply, and holds nothing back', () =>
  onFreshLaunch(async (first) => {
    mockMustAsk.mockReturnValue(Effect.succeed(false));
    await promised(first.ageChecked);
    expect(mockAsk).not.toHaveBeenCalled();
    expect(first.deviceAgeGroup()).toBeNull();
    expect(await isSettledIn(first)).toBe(true);
  }));

it('asks only after the first screen, and holds back what waits for the answer until then', () =>
  onFreshLaunch(async (first) => {
    const checking = promised(first.ageChecked);
    await jest.advanceTimersByTimeAsync(SPLASH_HOLD_MAX_MS - 1);
    expect(mockAsk).not.toHaveBeenCalled();
    expect(await isSettledIn(first)).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await checking;
    expect(await isSettledIn(first)).toBe(true);
    expect(first.deviceAgeGroup()).toBe('13to17');
  }));

it('keeps the answer and does not ask on the next launch', async () => {
  await launch();
  expect(await stored()).toMatchObject({ group: '13to17', declined: false });
  await launch();
  expect(mockAsk).toHaveBeenCalledTimes(1);
  expect(deviceAgeGroup()).toBe('13to17');
});

it('uses the last answer at once while a due recheck is still to come', async () => {
  await answeredBefore({ group: 'under13', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockAsk.mockReturnValue(Effect.never);
  const checking = Effect.runFork(ageChecked);
  await jest.advanceTimersByTimeAsync(0);
  expect(deviceAgeGroup()).toBe('under13');
  checking.interruptUnsafe();
});

it('follows a birthday when it asks again', async () => {
  await answeredBefore({ group: '13to17', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockAsk.mockReturnValue(Effect.succeed('adult'));
  await launch();
  expect(deviceAgeGroup()).toBe('adult');
});

it('never releases an expired adult answer to clear an account while checking eligibility', () =>
  onFreshLaunch(async (first) => {
    await answeredBefore({ group: 'adult', askedAt: NOW - AGE_RECHECK_AFTER_MS });
    mockMustAsk.mockReturnValue(Effect.never);
    const checking = Effect.runFork(first.ageChecked);
    await jest.advanceTimersByTimeAsync(0);
    expect(first.deviceAgeGroup()).toBeNull();
    expect(await isSettledIn(first)).toBe(false);
    checking.interruptUnsafe();
  }));

it('keeps a child’s stored answer after a failed read and retries before asking again', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await answeredBefore({ group: 'under13' });
  jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('disk'));
  mockAsk.mockReturnValue(Effect.succeed(null));
  await expect(promised(ageChecked)).resolves.toBe(false);
  await launch();
  expect(mockAsk).not.toHaveBeenCalled();
  expect(deviceAgeGroup()).toBe('under13');
});

it('leaves the app as it is after a refusal, and waits longer before it asks again', async () => {
  mockAsk.mockReturnValue(Effect.succeed(null));
  await launch();
  expect(deviceAgeGroup()).toBeNull();
  jest.setSystemTime(NOW + AGE_RECHECK_AFTER_MS);
  await launch();
  expect(mockAsk).toHaveBeenCalledTimes(1);
  jest.setSystemTime(NOW + DECLINED_RECHECK_AFTER_MS + SPLASH_HOLD_MAX_MS);
  await launch();
  expect(mockAsk).toHaveBeenCalledTimes(2);
});

it('forgets an old answer once the law no longer applies here', async () => {
  await answeredBefore({ group: '13to17', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockMustAsk.mockReturnValue(Effect.succeed(false));
  await launch();
  expect(deviceAgeGroup()).toBeNull();
  expect(await stored()).toBeNull();
});

it('waits for the user to open an app the phone started in the background', () =>
  onFreshLaunch(async (first) => {
    const state = jest.requireActual<typeof import('react-native')>('react-native').AppState;
    const changed = jest.spyOn(state, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
    state.currentState = 'background';
    const checking = promised(first.ageChecked);
    await jest.advanceTimersByTimeAsync(10 * SPLASH_HOLD_MAX_MS);
    expect(changed).toHaveBeenCalled();
    expect(mockAsk).not.toHaveBeenCalled();
    expect(await isSettledIn(first)).toBe(false);
    for (const [, listener] of changed.mock.calls) listener('active');
    await jest.advanceTimersByTimeAsync(0);
    await expect(checking).resolves.toBe(true);
    expect(first.deviceAgeGroup()).toBe('13to17');
  }));

it('does not let a refusal undo an age it was told before', async () => {
  await answeredBefore({ group: 'under13', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockAsk.mockReturnValue(Effect.succeed(null));
  await launch();
  expect(deviceAgeGroup()).toBe('under13');
});

it.each([
  ['the region check', () => mockMustAsk.mockReturnValue(Effect.fail(new Error('no store')))],
  ['the question', () => mockAsk.mockReturnValue(Effect.fail(new Error('no network')))],
])('releases what waits when %s fails, and stores nothing', (_step, fail) =>
  onFreshLaunch(async (first) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    fail();
    const checking = promised(first.ageChecked);
    await jest.advanceTimersByTimeAsync(SPLASH_HOLD_MAX_MS);
    await checking;
    expect(await isSettledIn(first)).toBe(true);
    expect(await stored()).toBeNull();
  }));

it('asks again on the launch after a failure', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockAsk.mockReturnValueOnce(Effect.fail(new Error('no network')));
  await launch();
  await launch();
  expect(mockAsk).toHaveBeenCalledTimes(2);
  expect(deviceAgeGroup()).toBe('13to17');
});

it.each(['{', '{"group":"teen","askedAt":1,"declined":false}', '[]'])('asks again when the stored answer is unreadable: %s', async (raw) => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await AsyncStorage.setItem(AGE_ANSWER_KEY, raw);
  await launch();
  expect(deviceAgeGroup()).toBe('13to17');
});
