import * as Effect from 'effect/Effect';

import { accessPassLoaded, storedAccessPassFor as storedPassFor } from '@/lib/access-pass';
import { setAccessPassSource as setSource, type AccessPass, type HeldPassStore } from '@/lib/api/premium-queries';
import { storage } from '@/lib/device-storage';
import { attempting, promised } from '@/lib/effects';
import { promising } from '@/test-support/promising';

export type PromisedPassStore = {
  read: () => Promise<AccessPass | null>;
  write: (pass: AccessPass) => Promise<void>;
  forget: () => Promise<void>;
};

const heldPassStore = ({ read, write, forget }: PromisedPassStore): HeldPassStore => ({
  read: storage(read),
  write: (pass) => storage(() => write(pass)),
  forget: storage(forget),
});

export function setAccessPassSource(
  fetchPass: (() => Promise<AccessPass | null>) | null,
  ready?: Promise<void>,
  store?: PromisedPassStore,
): void {
  setSource(fetchPass && attempting(fetchPass), ready && Effect.promise(() => ready), store && heldPassStore(store));
}

export const loadAccessPass = promising(accessPassLoaded);

export const storedAccessPassFor = (owner: string): PromisedPassStore => {
  const { read, write, forget } = storedPassFor(owner);
  return { read: () => promised(read), write: promising(write), forget: () => promised(forget) };
};
