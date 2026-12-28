import type * as Effect from 'effect/Effect';
import React from 'react';
import { createRequiredContext } from '@/contexts/createRequiredContext';
import { useSavedSessions as useHook } from '@/hooks/useSavedSessions';
import type { SavedSession } from '@/lib/saved-sessions-store';
import { LiftResult } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import type { SaveSessionOptions, SaveSessionsResult, SessionEditOptions } from '@/lib/saved-sessions-actions';
import type { Schedule as ScheduleType } from '@/types/schedule';

interface SavedSessionsContextType {
  userId: string | null;
  isUserConfirmed: boolean;
  savedSessions: SavedSession[];
  isLoading: boolean;
  authExpired: boolean;
  syncFailed: boolean;
  sessionsLoaded: Effect.Effect<void>;
  athletesSaved: (athletes: LiftResult[], meet: MeetName, scheduleOverride?: ScheduleType) => Effect.Effect<SaveSessionsResult>;
  sessionSaved: (session: SavedSession, options?: SaveSessionOptions) => Effect.Effect<boolean>;
  sessionRemoved: (sessionId: string, options?: SessionEditOptions) => Effect.Effect<boolean>;
  isSessionSaved: (sessionId: string) => boolean;
  sessionsReset: (meet?: MeetName) => Effect.Effect<boolean>;
}

const [SavedSessionsContextProvider, useSavedSessions] = createRequiredContext<SavedSessionsContextType>('SavedSessions');

export { useSavedSessions };

export function SavedSessionsProvider({ children }: { children: React.ReactNode }) {
  const hook = useHook();

  return (
    <SavedSessionsContextProvider value={hook}>
      {children}
    </SavedSessionsContextProvider>
  );
}
