import React from 'react';
import { act, create } from 'react-test-renderer';
import { useSessionAthletes } from './useMeetAthletes';
import { storedMeetData } from '@/lib/database/meet-data-reads';
import { getSessionAthletesFromMeetCache, saveSessionAthletes } from '@/lib/database/session-roster-cache';
import { fetchAthletesWithSession } from '@/lib/database/queries';
import { runMeetClear } from '@/lib/database/offline-clears';
import { deferred } from '@/test-support/async';
import { renderHook } from '@/test-support/render';
import type { LiftResult } from '@/data/types/athletes';
import { setAccessPassSource } from '@/lib/api/premium-queries';
import { subscribeTestUser } from '@/test-support/subscriber';

jest.mock('@/lib/networkUtils', () => ({
  onReconnect: jest.fn(() => () => {}),
}));
jest.mock('@/lib/database/meet-data-reads', () => ({ storedMeetData: jest.fn() }));
jest.mock('@/lib/database/session-roster-cache', () => ({
  getSessionAthletesFromMeetCache: jest.fn(async () => []),
  saveSessionAthletes: jest.fn(),
}));
jest.mock('@/lib/database/queries', () => ({
  fetchAthletesWithSession: jest.fn(async () => []),
}));

it('does not decode the full meet again after the session cache reader returns empty', async () => {
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Test Meet', 1, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  expect(getSessionAthletesFromMeetCache).toHaveBeenCalledTimes(1);
  expect(storedMeetData).not.toHaveBeenCalled();
  expect(fetchAthletesWithSession).toHaveBeenCalledTimes(1);
  expect(current.athletes).toEqual([]);
  expect(current.isLoading).toBe(false);
  expect(current.loadError).toBeNull();
  act(() => { tree.unmount(); });
});

it('loads a public start list for a subscriber who signs out meanwhile', async () => {
  subscribeTestUser();
  const answer = deferred<LiftResult[]>();
  jest.mocked(fetchAthletesWithSession).mockReturnValueOnce(answer.promise);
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

  (fetchAthletesWithSession as jest.Mock).mockRejectedValueOnce(new Error('Request failed'));
  await act(async () => { await current.refreshAthletes(); });

  expect(current.athletes).toEqual([]);
  expect(current.loadError).toBe('Request failed');
  act(() => { tree.unmount(); });
  jest.restoreAllMocks();
});

it('reports a failed load when nothing is cached', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  (fetchAthletesWithSession as jest.Mock).mockRejectedValueOnce(new Error('Request failed'));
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
  (getSessionAthletesFromMeetCache as jest.Mock).mockResolvedValue(cached);
  (fetchAthletesWithSession as jest.Mock).mockResolvedValue([]);
  let current!: ReturnType<typeof useSessionAthletes>;
  function Harness() {
    current = useSessionAthletes('Reimport Meet', 4, 'Red');
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Harness />); });
  await act(async () => { await current.refreshAthletes(); });

  expect(fetchAthletesWithSession).toHaveBeenCalled();
  expect(current.athletes).toEqual(cached);
  expect(current.loadError).toBeNull();
  expect(saveSessionAthletes).not.toHaveBeenCalled();
  act(() => { tree.unmount(); });
  (getSessionAthletesFromMeetCache as jest.Mock).mockResolvedValue([]);
});

it('neither shows nor saves session athletes that were asked for before the meet was cleared', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const answer = deferred<LiftResult[]>();
  jest.mocked(fetchAthletesWithSession).mockReturnValueOnce(answer.promise);
  const session = renderHook(() => useSessionAthletes('Cleared Meet', 5, 'Red'));
  await act(async () => {});
  await act(async () => {
    await runMeetClear('Cleared Meet', async () => {});
    answer.resolve([{ name: 'Late Lifter', session: { number: 5, platform: 'Red' } } as unknown as LiftResult]);
  });
  expect(session.current.athletes).toEqual([]);
  expect(saveSessionAthletes).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});
