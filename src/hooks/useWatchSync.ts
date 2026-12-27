import * as Effect from 'effect/Effect';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useSavedSessions } from '@/contexts/SavedSessionsContext';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import { useOwnerReset } from '@/hooks/saved-sessions/useOwnerReset';
import { createWriteChain, inTurn } from '@/lib/data/write-chain';
import { latestSchedule } from '@/lib/database/latest-schedule';
import { logged } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';
import { sessionEditTimes } from '@/lib/session-edit-times';
import { parseWatchChanges, watchChangesApplied } from '@/lib/watch-changes';
import { buildWatchSnapshotContent } from '@/lib/watch-snapshot';
import { resolvedMeetTimeZone } from '@/utils/timezone';
import {
  hasWatchBridge,
  receivedWatchChanges,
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
  const resetOwner = useOwnerReset(userId, userId === null && isUserConfirmed);
  const [runInOrder] = useState(createWriteChain);
  const isReady = hasWatchBridge() && isUserConfirmed && !isLoading;

  useEffect(() => {
    if (!hasWatchBridge() || !resetOwner) return;
    lastSentRef.current = null;
    sendWatchSnapshot({ sent_at_ms: Date.now(), user_id: userId, selected_meet: null, time_zone: null, saved_sessions: [], handled_changes: [] });
  }, [userId, resetOwner]);

  const receivedChangesApplied = useEffectEvent(() =>
    Effect.gen(function* () {
      const changes = parseWatchChanges(yield* receivedWatchChanges);
      const handled = yield* watchChangesApplied(changes, {
        userId,
        savedSessions,
        readEditTimes: sessionEditTimes,
        readSchedule: latestSchedule,
        saveSession: (session, options) => attempting(() => saveSession(session, options)),
        removeSession: (sessionId, options) => attempting(() => removeSession(sessionId, options)),
      });
      setHandledChangeIds((shown) =>
        shown.length === handled.length && shown.every((id, index) => id === handled[index]) ? shown : handled,
      );
    }),
  );

  const syncChanges = useEffectEvent(() => {
    Effect.runFork(
      inTurn(runInOrder, Effect.suspend(() => receivedChangesApplied())).pipe(
        bugsAsFailures,
        Effect.catch(logged('[Watch] Could not read changes from the watch', 'warn')),
      ),
    );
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
