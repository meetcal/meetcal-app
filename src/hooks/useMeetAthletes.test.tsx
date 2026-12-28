import * as Effect from 'effect/Effect';
import { promised } from '@/test-support/promising';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { useSessionAthletes } from './useMeetAthletes';
import { storedMeetData } from '@/lib/database/meet-data-reads';
import { withMeetClear } from '@/lib/database/offline-clears';
import { deferred } from '@/test-support/async';
import { renderHook } from '@/test-support/render';
import type { LiftResult } from '@/data/types/athletes';
import { subscribeTestUser } from '@/test-support/subscriber';
import { setAccessPassSource } from '@/test-support/promised-pass';

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));
jest.mock('@/lib/database/meet-data-reads', () => ({ storedMeetData: jest.fn() }));
const { attempting: mockAttempting } = jest.requireActual<typeof import('@/lib/effects')>('@/lib/effects');
const mockStored = jest.fn(async (): Promise<LiftResult[]> => []);
const mockSave = jest.fn(async () => {});
const mockFetch = jest.fn(async (): Promise<LiftResult[]> => []);
jest.mock('@/lib/database/session-roster-cache', () => ({
  storedSessionRoster: () => mockAttempting(mockStored),
  sessionRosterSaved: () => mockAttempting(mockSave),
}));
jest.mock('@/lib/database/queries', () => ({ latestSessionRoster: () => mockAttempting(mockFetch) }));

it('does not decode the full meet again after the session cache reader returns empty', async () => {
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Test Meet', 1, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  expect(mockStored).toHaveBeenCalledTimes(1);
  expect(storedMeetData).not.toHaveBeenCalled();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockSave).not.toHaveBeenCalled();
  expect(current.athletes).toEqual([]);
  expect(current.isLoading).toBe(false);
  expect(current.loadError).toBeNull();
  act(() => { tree.unmount(); });
});

it('loads a public start list for a subscriber who signs out meanwhile', async () => {
  subscribeTestUser();
  const answer = deferred<LiftResult[]>();
  mockFetch.mockReturnValueOnce(answer.promise);
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Signed Out Meet', 1, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  setAccessPassSource(null);
  await act(async () => { answer.resolve([]); });
  expect(current.loadError).toBeNull();
  expect(current.isLoading).toBe(false);
  act(() => { tree.unmount(); });
});

it('reports a failed refresh as a load failure after an empty answer', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Empty Then Failed Meet', 3, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  expect(current.athletes).toEqual([]);
  expect(current.loadError).toBeNull();

  mockFetch.mockRejectedValueOnce(new Error('Request failed'));
  await act(async () => { await promised(current.athletesRefreshed); });

  expect(current.athletes).toEqual([]);
  expect(current.loadError).toBe('Request failed');
  act(() => { tree.unmount(); });
  jest.restoreAllMocks();
});

it('reports a failed load when nothing is cached', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockFetch.mockRejectedValueOnce(new Error('Request failed'));
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Failed Meet', 2, 'Blue');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  expect(current.athletes).toEqual([]);
  expect(current.loadError).toBe('Request failed');
  act(() => { tree.unmount(); });
  jest.restoreAllMocks();
});

it('keeps the cached session athletes when the fresh answer is empty, and does not save it', async () => {
  const cached = [{ name: 'Cached Lifter', session: { number: 4, platform: 'Red' } }] as unknown as LiftResult[];
  mockStored.mockResolvedValue(cached);
  mockFetch.mockResolvedValue([]);
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Reimport Meet', 4, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  await act(async () => { await promised(current.athletesRefreshed); });

  expect(mockFetch).toHaveBeenCalled();
  expect(current.athletes).toEqual(cached);
  expect(current.loadError).toBeNull();
  expect(mockSave).not.toHaveBeenCalled();
  act(() => { tree.unmount(); });
  mockStored.mockResolvedValue([]);
});

it('keeps loading while nothing is stored, then shows only the athletes of the session', async () => {
  const athlete = (name: string, number: number, platform: string) => ({ name, session: { number, platform } }) as unknown as LiftResult;
  const answer = deferred<LiftResult[]>();
  mockFetch.mockReturnValueOnce(answer.promise);
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Mixed Meet', 5, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  expect(current.isLoading).toBe(true);

  await act(async () => {
    answer.resolve([athlete('Lifter A', 5, 'Red'), athlete('Lifter B', 5, 'Blue'), athlete('Lifter C', 6, 'Red')]);
  });

  expect(current.isLoading).toBe(false);
  expect(current.athletes.map(({ name }) => name)).toEqual(['Lifter A']);
  act(() => { tree.unmount(); });
});

it('neither shows nor saves session athletes that were asked for before the meet was cleared', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const answer = deferred<LiftResult[]>();
  mockSave.mockClear();
  mockFetch.mockReturnValueOnce(answer.promise);
  const session = renderHook(() => useSessionAthletes('Cleared Meet', 5, 'Red'));
  await act(async () => {});
  await act(async () => {
    await promised(withMeetClear('Cleared Meet', Effect.void));
    answer.resolve([{ name: 'Late Lifter', session: { number: 5, platform: 'Red' } } as unknown as LiftResult]);
  });
  expect(session.current.athletes).toEqual([]);
  expect(mockSave).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});
