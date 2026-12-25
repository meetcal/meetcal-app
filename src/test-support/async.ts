import { act } from 'react-test-renderer';

export type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason: unknown) => void;
};

export function deferred<T = void>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const UNTIL_MAX_TURNS = 200;

export async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < UNTIL_MAX_TURNS && !done(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (!done()) throw new Error(`not done after ${UNTIL_MAX_TURNS} turns`);
}

const EFFECT_FLUSH_TURNS = 5;

const setTimeoutUnfaked = setTimeout;

async function nextTurn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeoutUnfaked(resolve, 0);
  });
}

export async function flushPromises(): Promise<void> {
  for (let turn = 0; turn < EFFECT_FLUSH_TURNS; turn += 1) await nextTurn();
}

export async function flushEffects(): Promise<void> {
  for (let turn = 0; turn < EFFECT_FLUSH_TURNS; turn += 1) await act(nextTurn);
}
