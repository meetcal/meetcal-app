import * as Effect from 'effect/Effect';
import { NativeModules, Platform } from 'react-native';
import { attempting } from '@/lib/effects';
import { devLog } from '@/lib/logger';

let hasLoggedMissingModule = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

const REINDEX_DEBOUNCE_MS = 2000;

const performReindex = () => {
  if (Platform.OS !== 'ios') return;

  const module = NativeModules.AppIntentsBridge;
  if (!module?.reindexAppEntities) {
    if (!hasLoggedMissingModule) {
      devLog('[AppIntents] Native module not available');
      hasLoggedMissingModule = true;
    }
    return;
  }

  Effect.runFork(
    attempting(() => module.reindexAppEntities()).pipe(
      Effect.catch(({ cause }) => Effect.sync(() => console.warn('[AppIntents] reindexAppEntities failed', cause))),
    ),
  );
};

export const reindexAppEntities = (): void => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    performReindex();
  }, REINDEX_DEBOUNCE_MS);
};
