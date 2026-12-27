import { useEffect, useState, useCallback, useRef } from 'react';
import * as Updates from 'expo-updates';
import { Alert, AppState, Platform } from 'react-native';
import { promised } from '@/lib/effects';
import { networkAvailable } from '@/lib/networkUtils';
import { devLog } from '@/lib/logger';

export interface OTAUpdateState {
  isDownloading: boolean;
  isUpdateAvailable: boolean;
  error: string | null;
}

export interface OTAUpdateActions {
  downloadAndRestart: () => Promise<void>;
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

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const withdrawPrompt = useCallback(() => {
    if (!isMountedRef.current) return;
    setState(prev =>
      prev.isUpdateAvailable && !prev.isDownloading
        ? { ...prev, isUpdateAvailable: false }
        : prev,
    );
  }, []);

  const resetState = useCallback(() => {
    if (!isMountedRef.current) return;
    setState(prev => ({
      ...prev,
      isDownloading: false,
      error: null,
    }));
  }, []);

  const checkForUpdate = useCallback(async () => {
    if (__DEV__) {
      devLog('[OTA] Skipping update check in development mode');
      return;
    }

    if (!Updates.isEnabled) {
      devLog('[OTA] Updates are not enabled');
      return;
    }

    const hasNetwork = await promised(networkAvailable);
    if (!hasNetwork) {
      devLog('[OTA] Skipping update check - no network available');
      return;
    }

    try {
      const update = await Updates.checkForUpdateAsync();
      if (!isMountedRef.current) return;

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
    } catch (error) {
      console.error('[OTA] Error checking for updates:', error);
      resetState();
    }
  }, [resetState, withdrawPrompt]);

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
    if (!isMountedRef.current) return;
    setState(prev => ({
      ...prev,
      isUpdateAvailable: false,
      isDownloading: false,
      error: null,
    }));
  }, []);

  const downloadAndRestart = useCallback(async () => {
    if (!state.isUpdateAvailable) return;

    try {
      setState(prev => ({ ...prev, isDownloading: true, error: null }));

      await Updates.fetchUpdateAsync();

      Alert.alert(
        'Update Downloaded',
        'The app needs to restart to apply the update. Continue?',
        [
          {
            text: 'Later',
            style: 'cancel',
            onPress: () => dismissUpdate(),
          },
          {
            text: 'Restart Now',
            onPress: async () => {
              try {
                await Updates.reloadAsync();
              } catch (error) {
                console.error('[OTA] Error restarting app:', error);
                setState(prev => ({ 
                  ...prev, 
                  isDownloading: false,
                  error: 'Failed to restart app'
                }));
              }
            },
          },
        ]
      );
    } catch (error) {
      console.error('[OTA] Error downloading update:', error);
      setState(prev => ({ 
        ...prev, 
        isDownloading: false,
        error: "Couldn't download the update. Check your connection and try again."
      }));
    }
  }, [state.isUpdateAvailable, dismissUpdate]);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      void checkForUpdate();
    }
  }, [checkForUpdate]);

  const lastForegroundCheckRef = useRef<number>(Date.now());

  useEffect(() => {
    if (Platform.OS === 'web') return;

    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState !== 'active') return;
      const now = Date.now();
      if (now - lastForegroundCheckRef.current < FOREGROUND_CHECK_THROTTLE_MS) return;
      lastForegroundCheckRef.current = now;
      void checkForUpdate();
    });

    return () => subscription.remove();
  }, [checkForUpdate]);

  return {
    ...state,
    downloadAndRestart,
    dismissUpdate,
  };
}