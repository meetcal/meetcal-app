import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Effect from 'effect/Effect';

import { storage } from '@/lib/device-storage';
import { promised } from '@/lib/effects';

const STORAGE_REMOVE_BATCH_SIZE = 500;

export const STORAGE_READ_BATCH_SIZE = 500;

const STORAGE_WRITE_BATCH_SIZE = 500;

export const storedTexts = Effect.fnUntraced(function* (keys: readonly string[]) {
  const values = new Map<string, string | null>();
  for (let offset = 0; offset < keys.length; offset += STORAGE_READ_BATCH_SIZE) {
    const slice = keys.slice(offset, offset + STORAGE_READ_BATCH_SIZE);
    const entries = yield* storage(() => AsyncStorage.getMany(slice));
    slice.forEach((key) => {
      values.set(key, entries[key] ?? null);
    });
  }
  return values;
});

export const removeAllStored = Effect.fnUntraced(function* (keys: readonly string[]) {
  for (let offset = 0; offset < keys.length; offset += STORAGE_REMOVE_BATCH_SIZE) {
    yield* storage(() => AsyncStorage.removeMany(keys.slice(offset, offset + STORAGE_REMOVE_BATCH_SIZE)));
  }
});

export const storeTexts = Effect.fnUntraced(function* (pairs: readonly [string, string][]) {
  for (let offset = 0; offset < pairs.length; offset += STORAGE_WRITE_BATCH_SIZE) {
    yield* storage(() => AsyncStorage.setMany(Object.fromEntries(pairs.slice(offset, offset + STORAGE_WRITE_BATCH_SIZE))));
  }
});

export function removeManyBatched(keys: readonly string[]): Promise<void> {
  return promised(removeAllStored(keys));
}

export function setManyBatched(pairs: readonly [string, string][]): Promise<void> {
  return promised(storeTexts(pairs));
}
