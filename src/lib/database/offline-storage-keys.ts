import { MeetName } from '@/data/types/meet';
import { normalizeAthleteName, normalizePlatformKey } from '@/lib/athletes';
import { readOldFormat } from '@/lib/old-formats';

const SCHEDULE_KEY_PREFIX = 'meetcal_schedule_';

export const ATHLETES_KEY_PREFIX = 'meetcal_athletes_';

export const SESSION_ATHLETES_KEY_PREFIX = 'meetcal_session_athletes_';

export const LIFTING_RESULTS_KEY_PREFIX = 'meetcal_lifting_results_';

export function scheduleStorageKey(meetId: string): string {
  return `${SCHEDULE_KEY_PREFIX}${meetId}`;
}

export function athletesStorageKey(meetId: string): string {
  return `${ATHLETES_KEY_PREFIX}${meetId}`;
}

export function liftingResultsStorageKey(meetId: string): string {
  return `${LIFTING_RESULTS_KEY_PREFIX}${meetId}`;
}

export const ATHLETE_HISTORY_KEY_PREFIX = 'meetcal_athlete_history_';

export const ATHLETE_BESTS_KEY_PREFIX = 'meetcal_athlete_bests_';

export function getAthleteHistoryKey(normalizedName: string): string {
  return `${ATHLETE_HISTORY_KEY_PREFIX}${normalizedName}`;
}

export const BESTS_MEMBER_MARKER = '__member_';

export function getAthleteBestsKey(normalizedName: string, memberId?: string): string {
  const name = `${ATHLETE_BESTS_KEY_PREFIX}${normalizedName}`;
  return memberId ? `${name}${BESTS_MEMBER_MARKER}${memberId}` : name;
}

export function legacyAthleteKeyName(name: string): string | null {
  return readOldFormat('athleteKeysBeforeNfc', () => {
    const legacy = name.trim().toLowerCase().replace(/\s+/g, ' ');
    return legacy.length > 0 && legacy !== normalizeAthleteName(name) ? legacy : null;
  });
}

export function getSessionAthletesKey(
  meetId: MeetName | string,
  sessionNumber: number,
  platform: string,
): string {
  return `${SESSION_ATHLETES_KEY_PREFIX}${encodeURIComponent(meetId)}:${sessionNumber}:${encodeURIComponent(normalizePlatformKey(platform))}`;
}

export const LIFTING_RESULTS_CHUNK_MARKER = '__chunk_';

export function meetIdOfStorageKey(key: string): string | null {
  if (key.startsWith(SESSION_ATHLETES_KEY_PREFIX)) {
    const rest = key.slice(SESSION_ATHLETES_KEY_PREFIX.length);
    const end = rest.indexOf(':');
    if (end <= 0) return null;
    try {
      return decodeURIComponent(rest.slice(0, end));
    } catch {
      return null;
    }
  }
  for (const prefix of [SCHEDULE_KEY_PREFIX, ATHLETES_KEY_PREFIX, LIFTING_RESULTS_KEY_PREFIX]) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const chunkAt = rest.indexOf(LIFTING_RESULTS_CHUNK_MARKER);
    const meetId = chunkAt === -1 ? rest : rest.slice(0, chunkAt);
    return meetId.length > 0 ? meetId : null;
  }
  return null;
}
