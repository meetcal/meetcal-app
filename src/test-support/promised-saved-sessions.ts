import { athletesSaved, sessionRemoved, sessionSaved, sessionsReset } from '@/lib/saved-sessions-actions';
import { savedSessionsLoaded } from '@/lib/saved-sessions-load';
import { promising } from '@/test-support/promising';

export const saveSession = promising(sessionSaved);
export const removeSession = promising(sessionRemoved);
export const saveAllFromAthletes = promising(athletesSaved);
export const resetAllSessions = promising(sessionsReset);
export const loadSavedSessions = promising(savedSessionsLoaded);
