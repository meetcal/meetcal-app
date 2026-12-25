import React, { createContext, useContext, useEffect } from 'react';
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
  loadSavedSessions: () => Promise<void>;
  saveAllFromAthletes: (athletes: LiftResult[], meet: MeetName, scheduleOverride?: ScheduleType) => Promise<SaveSessionsResult>;
  saveSession: (session: SavedSession, options?: SaveSessionOptions) => Promise<boolean>;
  removeSession: (sessionId: string, options?: SessionEditOptions) => Promise<boolean>;
  isSessionSaved: (sessionId: string) => boolean;
  resetAllSessions: (meet?: MeetName) => Promise<boolean>;
  migrateLegacySessions: (currentMeet: MeetName) => Promise<boolean>;
}

const SavedSessionsContext = createContext<SavedSessionsContextType | undefined>(undefined);
let hasWarnedMissingProvider = false;

const fallbackContext: SavedSessionsContextType = {
  userId: null,
  isUserConfirmed: false,
  savedSessions: [],
  isLoading: false,
  authExpired: false,
  syncFailed: false,
  loadSavedSessions: async () => {},
  saveAllFromAthletes: async () => ({ total: 0, saved: 0 }),
  saveSession: async () => false,
  removeSession: async () => false,
  isSessionSaved: () => false,
  resetAllSessions: async () => false,
  migrateLegacySessions: async () => false,
};

export function SavedSessionsProvider({ children }: { children: React.ReactNode }) {
  const hook = useHook();

  return (
    <SavedSessionsContext.Provider value={hook}>
      {children}
    </SavedSessionsContext.Provider>
  );
}

export function useSavedSessions() {
  const context = useContext(SavedSessionsContext);
  const isMissingProvider = context === undefined;
  useEffect(() => {
    if (isMissingProvider && !hasWarnedMissingProvider) {
      console.error('[SavedSessionsContext] useSavedSessions called outside SavedSessionsProvider');
      hasWarnedMissingProvider = true;
    }
  }, [isMissingProvider]);
  return context ?? fallbackContext;
}
