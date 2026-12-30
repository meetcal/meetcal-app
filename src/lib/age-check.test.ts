import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { AGE_ANSWER_KEY, AGE_RECHECK_AFTER_MS, ageChecked, DECLINED_RECHECK_AFTER_MS } from '@/lib/age-check';
import { deviceAgeAwaited, deviceAgeGroup, resetKnownAgeForTests } from '@/lib/known-age';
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
const isSettled = async () => {
  let settled = false;
  const waiting = Effect.runFork(deviceAgeAwaited.pipe(Effect.andThen(Effect.sync(() => void (settled = true)))));
  await jest.advanceTimersByTimeAsync(0);
  waiting.interruptUnsafe();
  return settled;
};
const launch = async () => {
  resetKnownAgeForTests();
  const checking = promised(ageChecked);
  await jest.advanceTimersByTimeAsync(SPLASH_HOLD_MAX_MS);
  await checking;
};

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW });
  await AsyncStorage.clear();
  jest.clearAllMocks();
  resetKnownAgeForTests();
  mockMustAsk.mockReturnValue(Effect.succeed(true));
  mockAsk.mockReturnValue(Effect.succeed('13to17'));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('never asks where the law does not apply, and holds nothing back', async () => {
  mockMustAsk.mockReturnValue(Effect.succeed(false));
  await launch();
  expect(mockAsk).not.toHaveBeenCalled();
  expect(deviceAgeGroup()).toBeNull();
  expect(await isSettled()).toBe(true);
});

it('asks after the first screen, keeps the answer and does not ask on the next launch', async () => {
  const checking = promised(ageChecked);
  await jest.advanceTimersByTimeAsync(SPLASH_HOLD_MAX_MS - 1);
  expect(mockAsk).not.toHaveBeenCalled();
  expect(await isSettled()).toBe(false);
  await jest.advanceTimersByTimeAsync(1);
  await checking;
  expect(deviceAgeGroup()).toBe('13to17');
  expect(await stored()).toMatchObject({ group: '13to17', declined: false });

  await launch();
  expect(mockAsk).toHaveBeenCalledTimes(1);
  expect(deviceAgeGroup()).toBe('13to17');
});

it('uses the last answer at once while a due recheck is still to come', async () => {
  await answeredBefore({ group: 'under13', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockAsk.mockReturnValue(Effect.never);
  const checking = Effect.runFork(ageChecked);
  expect(await isSettled()).toBe(true);
  expect(deviceAgeGroup()).toBe('under13');
  checking.interruptUnsafe();
});

it('follows a birthday when it asks again', async () => {
  await answeredBefore({ group: '13to17', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockAsk.mockReturnValue(Effect.succeed('adult'));
  await launch();
  expect(deviceAgeGroup()).toBe('adult');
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

it('does not let a refusal undo an age it was told before', async () => {
  await answeredBefore({ group: 'under13', askedAt: NOW - AGE_RECHECK_AFTER_MS });
  mockAsk.mockReturnValue(Effect.succeed(null));
  await launch();
  expect(deviceAgeGroup()).toBe('under13');
});

it.each([
  ['the region check', () => mockMustAsk.mockReturnValue(Effect.fail(new Error('no store')))],
  ['the question', () => mockAsk.mockReturnValue(Effect.fail(new Error('no network')))],
])('releases what waits when %s fails, stores nothing and asks again next launch', async (_step, fail) => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  fail();
  await launch();
  expect(await isSettled()).toBe(true);
  expect(await stored()).toBeNull();
});

it.each(['{', '{"group":"teen","askedAt":1,"declined":false}', '[]'])('asks again when the stored answer is unreadable: %s', async (raw) => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await AsyncStorage.setItem(AGE_ANSWER_KEY, raw);
  await launch();
  expect(deviceAgeGroup()).toBe('13to17');
});
