import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { bugsAsFailures, caught, thrownError, type Caught } from '@/lib/effects';

export class StorageFailed extends Data.TaggedError('StorageFailed')<Caught> {}

export class StoredUnreadable extends Data.TaggedError('StoredUnreadable')<Caught> {}

export const storage = <A>(use: () => Promise<A>): Effect.Effect<A, StorageFailed> =>
  Effect.tryPromise({ try: use, catch: (cause) => new StorageFailed(caught(cause)) });

export const decoding = <A>(read: () => A): Effect.Effect<A, StoredUnreadable> =>
  Effect.try({ try: read, catch: (cause) => new StoredUnreadable(caught(cause)) });

export const storedText = (key: string) => storage(() => AsyncStorage.getItem(key));

export const allStorageKeys = storage(() => AsyncStorage.getAllKeys());

export const storeText = (key: string, value: string) => storage(() => AsyncStorage.setItem(key, value));

export const storeJson = (key: string, value: unknown) => storage(() => AsyncStorage.setItem(key, JSON.stringify(value)));

export const removeStored = (...keys: readonly [string, ...string[]]) =>
  storage(() => (keys.length === 1 ? AsyncStorage.removeItem(keys[0]) : AsyncStorage.removeMany([...keys])));

export const logged = (message: string, level: 'error' | 'warn' = 'error') => (failure: unknown) =>
  Effect.sync(() => console[level](message, thrownError(failure)));

export const loggedAs = <A>(fallback: A, message: string, level?: 'error' | 'warn') => (failure: unknown) =>
  logged(message, level)(failure).pipe(Effect.as(fallback));

export type ClearTally = { failed: number };

export const tallied =
  (message: string) =>
  <A, E>(clear: Effect.Effect<A, E>): Effect.Effect<ClearTally> =>
    clear.pipe(Effect.as({ failed: 0 }), bugsAsFailures, Effect.catch(loggedAs({ failed: 1 }, message)));

export const totalTally = (tallies: readonly ClearTally[]): ClearTally => ({
  failed: tallies.reduce((failed, tally) => failed + tally.failed, 0),
});
