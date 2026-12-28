import type { useSavedSessions } from '@/hooks/useSavedSessions';
import { athletesSaved, sessionRemoved, sessionSaved, sessionsReset } from '@/lib/saved-sessions-actions';
import { savedSessionsLoaded } from '@/lib/saved-sessions-load';
import { promising } from '@/test-support/promising';

export const saveSession = promising(sessionSaved);
export const removeSession = promising(sessionRemoved);
export const saveAllFromAthletes = promising(athletesSaved);
export const resetAllSessions = promising(sessionsReset);
export const loadSavedSessions = promising(savedSessionsLoaded);

export const promisedSavedSessions = ({
  sessionsLoaded,
  sessionSaved: saved,
  sessionRemoved: removed,
  athletesSaved: savedFromAthletes,
  sessionsReset: reset,
  ...shown
}: ReturnType<typeof useSavedSessions>) => ({
  ...shown,
  loadSavedSessions: promising(() => sessionsLoaded),
  saveSession: promising(saved),
  removeSession: promising(removed),
  saveAllFromAthletes: promising(savedFromAthletes),
  resetAllSessions: promising(reset),
});
