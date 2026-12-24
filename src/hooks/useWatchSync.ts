import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useSavedSessions } from '@/contexts/SavedSessionsContext';
import { useSelectedMeet } from '@/contexts/SelectedMeetContext';
import type { MeetName } from '@/data/types/meet';
import { createWriteChain } from '@/lib/data/write-chain';
import { getMeetSchedule } from '@/lib/database/meet-data-reads';
import { fetchSchedule } from '@/lib/database/queries';
import { readSessionEditTimes } from '@/lib/session-edit-times';
import { applyWatchChanges, parseWatchChanges } from '@/lib/watch-changes';
import { buildWatchSnapshotContent } from '@/lib/watch-snapshot';
import type { Schedule } from '@/types/schedule';
import { resolvedMeetTimeZone } from '@/utils/timezone';
import {
  hasWatchBridge,
  readReceivedWatchChanges,
  sendWatchSnapshot,
  subscribeToWatchChanges,
} from '@/utils/watchBridge';

export const WATCH_SNAPSHOT_DEBOUNCE_MS = 500;

async function readScheduleForSave(meet: MeetName): Promise<Schedule> {
  const cached = await getMeetSchedule(meet);
  return cached.length > 0 ? cached : fetchSchedule(meet);
}

export function useWatchSync(): void {
  const { savedSessions, userId, isLoading, saveSession, removeSession } = useSavedSessions();
  const { selectedMeet, meetDetails, isLoading: isMeetLoading } = useSelectedMeet();
  const [handledChangeIds, setHandledChangeIds] = useState<readonly string[]>([]);
  const lastSentRef = useRef<string | null>(null);
  const [runInOrder] = useState(createWriteChain);
  const isReady = hasWatchBridge() && !isLoading;

  const applyReceivedChanges = useEffectEvent(async () => {
    const changes = parseWatchChanges(await readReceivedWatchChanges());
    const handled = await applyWatchChanges(changes, {
      userId,
      savedSessions,
      readEditTimes: readSessionEditTimes,
      readSchedule: readScheduleForSave,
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
