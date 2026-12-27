import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { fullMeetPrefetched, meetWarmed, quickMeetPrefetched } from '@/lib/database/meet-manager';
import { promising } from '@/test-support/promising';

type WarmOptions = { rosterAfter?: Promise<void> };

const firstScreenIn = ({ rosterAfter }: WarmOptions = {}) => (rosterAfter ? { rosterAfter: Effect.promise(() => rosterAfter) } : {});

export const prefetchMeetData = promising(fullMeetPrefetched);
export const prefetchCriticalMeetData = promising((meet: MeetName, options?: WarmOptions) => quickMeetPrefetched(meet, firstScreenIn(options)));
export const warmMeetData = promising((meet: MeetName, options?: WarmOptions) => meetWarmed(meet, firstScreenIn(options)));
