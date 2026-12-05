import { NativeModules, Platform } from 'react-native';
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

  try {
    const result = module.reindexAppEntities();
    if (result && typeof result.then === 'function') {
      result.catch((error: unknown) => {
        console.warn('[AppIntents] reindexAppEntities failed', error);
      });
    }
  } catch (error) {
    console.warn('[AppIntents] reindexAppEntities threw', error);
  }
};

export const reindexAppEntities = (): Promise<void> => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    performReindex();
  }, REINDEX_DEBOUNCE_MS);

  return Promise.resolve();
};
