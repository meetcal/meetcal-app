import { useMemo } from 'react';

import type { MeetName } from '@/data/types/meet';
import { useScheduleData } from '@/hooks/useScheduleData';
import {
  buildSessionScheduleLookup,
  savedScheduleMeet,
  type SessionLookupByMeet,
} from '@/lib/saved-schedule-lookup';

export function useSavedScheduleLookup(
  savedSessions: readonly { meet?: string | null }[],
  selectedMeet: MeetName | null,
  allowedMeetNames: ReadonlySet<string>,
): { sessionLookupByMeet: SessionLookupByMeet; isLoading: boolean; loadError: string | null } {
  const meet = savedScheduleMeet(savedSessions, selectedMeet, allowedMeetNames);
  const { schedule, isLoading, loadError } = useScheduleData(meet);

  const sessionLookupByMeet = useMemo<SessionLookupByMeet>(() => {
    const byMeet: SessionLookupByMeet = new Map();
    if (meet && schedule.length > 0) {
      byMeet.set(meet, buildSessionScheduleLookup(schedule));
    }
    return byMeet;
  }, [meet, schedule]);

  return { sessionLookupByMeet, isLoading, loadError };
}
