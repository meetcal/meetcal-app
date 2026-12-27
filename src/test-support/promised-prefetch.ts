import { fullMeetPrefetched, meetWarmed, quickMeetPrefetched } from '@/lib/database/meet-manager';
import { promising } from '@/test-support/promising';

export const prefetchMeetData = promising(fullMeetPrefetched);
export const prefetchCriticalMeetData = promising(quickMeetPrefetched);
export const warmMeetData = promising(meetWarmed);
