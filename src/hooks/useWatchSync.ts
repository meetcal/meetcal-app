import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useSavedSessions } from '@/contexts/SavedSessionsContext';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import { createWriteChain } from '@/lib/data/write-chain';
import { readLatestSchedule } from '@/lib/database/latest-schedule';
import { promised } from '@/lib/effects';
import { sessionEditTimes } from '@/lib/session-edit-times';
import { applyWatchChanges, parseWatchChanges } from '@/lib/watch-changes';
import { buildWatchSnapshotContent } from '@/lib/watch-snapshot';
import { resolvedMeetTimeZone } from '@/utils/timezone';
import {
  hasWatchBridge,
  readReceivedWatchChanges,
  sendWatchSnapshot,
  subscribeToWatchChanges,
} from '@/utils/watchBridge';

export const WATCH_SNAPSHOT_DEBOUNCE_MS = 500;

export function useWatchSync(): void {
  const { savedSessions, userId, isUserConfirmed, isLoading, saveSession, removeSession } = useSavedSessions();
  const { selectedMeet, meetDetails, isLoading: isMeetListLoading, isResolvingStoredMeet } = useSelectedMeet();
  const isMeetLoading = isMeetListLoading || isResolvingStoredMeet;
  const [handledChangeIds, setHandledChangeIds] = useState<readonly string[]>([]);
  const lastSentRef = useRef<string | null>(null);
  const lastOwner = useRef<string | null | undefined>(userId ?? undefined);
  const [runInOrder] = useState(createWriteChain);
  const isReady = hasWatchBridge() && isUserConfirmed && !isLoading;

  useEffect(() => {
    if (!hasWatchBridge() || (!userId && !isUserConfirmed) || lastOwner.current === userId) return;
    if (lastOwner.current || userId === null) {
      lastSentRef.current = null;
      sendWatchSnapshot({ sent_at_ms: Date.now(), user_id: userId, selected_meet: null, time_zone: null, saved_sessions: [], handled_changes: [] });
    }
    lastOwner.current = userId;
  }, [userId, isUserConfirmed]);

  const applyReceivedChanges = useEffectEvent(async () => {
    const changes = parseWatchChanges(await readReceivedWatchChanges());
    const handled = await applyWatchChanges(changes, {
      userId,
      savedSessions,
      readEditTimes: (owner) => promised(sessionEditTimes(owner)),
      readSchedule: readLatestSchedule,
      saveSession,
      removeSession,
    });
    setHandledChangeIds((shown) =>
      shown.length === handled.length && shown.every((id, index) => id === handled[index]) ? shown : handled,
    );
  });

  const syncChanges = useEffectEvent(() => {
    runInOrder(() => applyReceivedChanges()).catch((error: unknown) => {
      console.warn('[Watch] Could not read changes from the watch', error);
    });
  });

  useEffect(() => {
    if (!isReady) return;
    syncChanges();
    const unsubscribe = subscribeToWatchChanges(() => syncChanges());
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncChanges();
    });
    return () => {
      unsubscribe();
      foreground.remove();
    };
  }, [isReady, userId]);

  useEffect(() => {
    if (!isReady || isMeetLoading) return;
    if (selectedMeet !== null && meetDetails?.name !== selectedMeet) return;
    const content = buildWatchSnapshotContent({
      userId,
      selectedMeet,
      timeZone: resolvedMeetTimeZone(meetDetails),
      savedSessions,
      handledChangeIds,
    });
    const timer = setTimeout(() => {
      const serialized = JSON.stringify(content);
      if (serialized === lastSentRef.current) return;
      lastSentRef.current = serialized;
      sendWatchSnapshot({ sent_at_ms: Date.now(), ...content });
    }, WATCH_SNAPSHOT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [handledChangeIds, isMeetLoading, isReady, meetDetails, savedSessions, selectedMeet, userId]);
}
