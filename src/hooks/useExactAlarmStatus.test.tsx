import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create } from 'react-test-renderer';

import { useExactAlarmStatus } from './useExactAlarmStatus';
import type { ExactAlarmStatus } from '@/lib/exact-alarms';
import { deferred } from '@/test-support/async';

const mockRead = jest.fn<Promise<ExactAlarmStatus>, []>();

jest.mock('@/lib/exact-alarms', () => ({
  exactAlarmStatus: jest.requireActual<typeof import('@/lib/effects')>('@/lib/effects').attempting(() => mockRead()),
}));

let seen: (ExactAlarmStatus | null)[] = [];
function Harness() {
  seen.push(useExactAlarmStatus());
  return null;
}

let listener: ((state: AppStateStatus) => void) | undefined;
const remove = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  seen = [];
  listener = undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    listener = handler as (state: AppStateStatus) => void;
    return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('reads at mount and again on each return to the foreground', async () => {
  mockRead.mockResolvedValueOnce('denied').mockResolvedValueOnce('granted');
  await act(async () => {
    create(<Harness />);
  });
  expect(seen.at(-1)).toBe('denied');

  await act(async () => listener?.('background'));
  expect(mockRead).toHaveBeenCalledTimes(1);
  await act(async () => listener?.('active'));
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(seen.at(-1)).toBe('granted');
});

it('keeps the latest read when an older one lands after it', async () => {
  const first = deferred<ExactAlarmStatus>();
  const second = deferred<ExactAlarmStatus>();
  mockRead.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await act(async () => {
    create(<Harness />);
  });
  await act(async () => listener?.('active'));

  await act(async () => second.resolve('granted'));
  await act(async () => first.resolve('denied'));

  expect(seen.at(-1)).toBe('granted');
});

it('stops listening at unmount', async () => {
  mockRead.mockResolvedValueOnce('denied');
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<Harness />);
  });
  await act(async () => tree.unmount());
  expect(remove).toHaveBeenCalledTimes(1);
});
