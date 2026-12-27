import * as Effect from 'effect/Effect';
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import * as Updates from 'expo-updates';
import { Alert, AppState, Platform } from 'react-native';
import { useLatestRun } from '@/hooks/useLatestRun';
import { logged } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { networkAvailable } from '@/lib/networkUtils';
import { devLog } from '@/lib/logger';

export interface OTAUpdateState {
  isDownloading: boolean;
  isUpdateAvailable: boolean;
  error: string | null;
}

export interface OTAUpdateActions {
  downloadAndRestart: () => void;
  dismissUpdate: () => void;
}

const FOREGROUND_CHECK_THROTTLE_MS = 5 * 60 * 1000;

let dismissedUpdate: { id: string | null } | null = null;

export function resetOTADismissalForTests(): void {
  dismissedUpdate = null;
}

export function shouldPromptForUpdate({
  isAvailable,
  updateId,
  isUpdatePending,
  downloadedUpdateId = null,
  dismissed,
}: {
  isAvailable: boolean;
  updateId: string | null;
  isUpdatePending: boolean;
  downloadedUpdateId?: string | null;
  dismissed: { id: string | null } | null;
}): boolean {
  if (!isAvailable) return false;
  if (isPendingUpdate({ updateId, isUpdatePending, downloadedUpdateId })) return false;
  if (dismissed && (dismissed.id === null || dismissed.id === updateId)) return false;
  return true;
}

function isPendingUpdate({
  updateId,
  isUpdatePending,
  downloadedUpdateId,
}: {
  updateId: string | null;
  isUpdatePending: boolean;
  downloadedUpdateId: string | null;
}): boolean {
  if (!isUpdatePending) return false;
  return downloadedUpdateId === null || updateId === null || downloadedUpdateId === updateId;
}

export function useOTAUpdates(): OTAUpdateState & OTAUpdateActions {
  const [state, setState] = useState<OTAUpdateState>({
    isDownloading: false,
    isUpdateAvailable: false,
    error: null,
  });
  const { isUpdatePending, downloadedUpdate } = Updates.useUpdates();
  const downloadedUpdateId = downloadedUpdate?.updateId ?? null;
  const pendingRef = useRef({ isUpdatePending, downloadedUpdateId });
  useEffect(() => {
    pendingRef.current = { isUpdatePending, downloadedUpdateId };
  }, [isUpdatePending, downloadedUpdateId]);
  const promptedUpdateIdRef = useRef<string | null>(null);

  const { run, stop } = useLatestRun();

  const withdrawPrompt = useCallback(() => {
    setState(prev =>
      prev.isUpdateAvailable && !prev.isDownloading
        ? { ...prev, isUpdateAvailable: false }
        : prev,
    );
  }, []);

  const resetState = useCallback(() => {
    setState(prev => ({
      ...prev,
      isDownloading: false,
      error: null,
    }));
  }, []);

  const updateChecked = useMemo(
    () =>
      Effect.gen(function* () {
        if (__DEV__) {
          devLog('[OTA] Skipping update check in development mode');
          return;
        }

        if (!Updates.isEnabled) {
          devLog('[OTA] Updates are not enabled');
          return;
        }

        if (!(yield* networkAvailable)) {
          devLog('[OTA] Skipping update check - no network available');
          return;
        }

        const update = yield* attempting(() => Updates.checkForUpdateAsync());
        const updateId = update.isAvailable ? update.manifest.id ?? null : null;
        if (
          shouldPromptForUpdate({
            isAvailable: update.isAvailable,
            updateId,
            isUpdatePending: pendingRef.current.isUpdatePending,
            downloadedUpdateId: pendingRef.current.downloadedUpdateId,
            dismissed: dismissedUpdate,
          })
        ) {
          devLog('[OTA] Update available');
          promptedUpdateIdRef.current = updateId;
          setState(prev => ({ ...prev, isUpdateAvailable: true }));
        } else if (update.isAvailable) {
          devLog('[OTA] Update available but already downloaded or put off');
          withdrawPrompt();
        } else {
          devLog('[OTA] No update available');
          resetState();
        }
      }).pipe(
        bugsAsFailures,
        Effect.catch((failure) =>
          logged('[OTA] Error checking for updates:')(failure).pipe(Effect.andThen(Effect.sync(resetState))),
        ),
      ),
    [resetState, withdrawPrompt],
  );

  useEffect(() => {
    if (
      isPendingUpdate({
        updateId: promptedUpdateIdRef.current,
        isUpdatePending,
        downloadedUpdateId,
      })
    ) {
      withdrawPrompt();
    }
  }, [isUpdatePending, downloadedUpdateId, withdrawPrompt]);

  const dismissUpdate = useCallback(() => {
    dismissedUpdate = { id: promptedUpdateIdRef.current };
    setState({ isUpdateAvailable: false, isDownloading: false, error: null });
  }, []);

  const failedWith = useCallback(
    (logMessage: string, error: string) => (failure: unknown) =>
      logged(logMessage)(failure).pipe(
        Effect.andThen(Effect.sync(() => setState(prev => ({ ...prev, isDownloading: false, error })))),
      ),
    [],
  );

  const restart = useCallback(() => {
    Effect.runFork(
      attempting(() => Updates.reloadAsync()).pipe(
        Effect.catch(failedWith('[OTA] Error restarting app:', 'Failed to restart app')),
      ),
    );
  }, [failedWith]);

  const askToRestart = useCallback(() => {
    Alert.alert(
      'Update Downloaded',
      'The app needs to restart to apply the update. Continue?',
      [
        { text: 'Later', style: 'cancel', onPress: dismissUpdate },
        { text: 'Restart Now', onPress: restart },
      ]
    );
  }, [dismissUpdate, restart]);

  const downloadAndRestart = useCallback(() => {
    if (!state.isUpdateAvailable) return;
    setState(prev => ({ ...prev, isDownloading: true, error: null }));
    Effect.runFork(
      attempting(() => Updates.fetchUpdateAsync()).pipe(
        Effect.andThen(Effect.sync(askToRestart)),
        bugsAsFailures,
        Effect.catch(
          failedWith(
            '[OTA] Error downloading update:',
            "Couldn't download the update. Check your connection and try again.",
          ),
        ),
      ),
    );
  }, [askToRestart, failedWith, state.isUpdateAvailable]);

  const lastForegroundCheckRef = useRef<number>(Date.now());

  useEffect(() => {
    if (Platform.OS === 'web') return;

    void run(updateChecked);
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState !== 'active') return;
      const now = Date.now();
      if (now - lastForegroundCheckRef.current < FOREGROUND_CHECK_THROTTLE_MS) return;
      lastForegroundCheckRef.current = now;
      void run(updateChecked);
    });

    return () => {
      subscription.remove();
      stop();
    };
  }, [run, stop, updateChecked]);

  return {
    ...state,
    downloadAndRestart,
    dismissUpdate,
  };
}
