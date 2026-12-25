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
