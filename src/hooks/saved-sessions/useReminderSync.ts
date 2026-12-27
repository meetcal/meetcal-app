import * as Effect from 'effect/Effect';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { subscribeToReminderPreference } from '@/lib/reminder-preference';
import {
  createReminderSyncRunner,
  type ReminderSyncRunner,
  sessionRemindersSynced,
} from '@/lib/saved-sessions-reminders';
import type { SavedSession } from '@/lib/saved-sessions-store';

export function useReminderSync(
  sessions: SavedSession[],
  isSubscribed: boolean | null,
  ready: boolean,
): void {
  const runnerRef = useRef<ReminderSyncRunner | null>(null);
  runnerRef.current ??= createReminderSyncRunner();
  const runner = runnerRef.current;
  const [preferenceVersion, setPreferenceVersion] = useState(0);
  const [foregroundVersion, setForegroundVersion] = useState(0);

  useEffect(
    () => subscribeToReminderPreference(() => setPreferenceVersion((version) => version + 1)),
    [],
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') setForegroundVersion((version) => version + 1);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!ready) return;
    Effect.runFork(runner.run(sessionRemindersSynced(sessions, isSubscribed)));
  }, [foregroundVersion, isSubscribed, preferenceVersion, ready, runner, sessions]);
}
