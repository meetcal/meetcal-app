import * as Effect from 'effect/Effect';
import * as AtomRegistry from 'effect/reactivity/AtomRegistry';

import { lastYearBests } from '@/lib/last-year-bests';
import { loadBests } from '@/test-support/athlete-bests';
import { flushPromises } from '@/test-support/async';

jest.mock('@/lib/athlete-bests', () => jest.requireActual('@/test-support/athlete-bests'));

const waiting = new Map<number, () => void>();
const becomeIdle = () => waiting.forEach((run) => run());

beforeEach(() => {
  waiting.clear();
  loadBests.mockReset();
  globalThis.requestIdleCallback = (run) => {
    waiting.set(waiting.size + 1, () => run({ didTimeout: false, timeRemaining: () => 1 }));
    return waiting.size;
  };
  globalThis.cancelIdleCallback = (handle) => void waiting.delete(handle ?? 0);
});

function openRow(name: string) {
  const registry = AtomRegistry.make();
  const { view, loaded } = lastYearBests();
  registry.mount(view);
  const running = Effect.runFork(loaded({ name }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry)));
  return { shown: () => registry.get(view).bests, close: () => running.interruptUnsafe() };
}

it('asks only once the opening row has finished drawing', async () => {
  loadBests.mockResolvedValue({ 'Jane Doe': { snatch_best: 80, cj_best: 101, total: 181 } });
  const row = openRow('Jane Doe');
  await flushPromises();
  expect(loadBests).not.toHaveBeenCalled();

  becomeIdle();
  await flushPromises();
  expect(row.shown()).toEqual({ snatch_best: 80, cj_best: 101, total: 181 });
});

it('gives its idle time back when the row closes first', async () => {
  openRow('Jane Doe').close();
  await flushPromises();
  expect(waiting.size).toBe(0);
  expect(loadBests).not.toHaveBeenCalled();
});

it('shows no bests, not a spinner, for an athlete the answer leaves out', async () => {
  loadBests.mockResolvedValue({});
  const row = openRow('Jane Doe');
  becomeIdle();
  await flushPromises();
  expect(row.shown()).toEqual({ snatch_best: null, cj_best: null, total: null });
});
