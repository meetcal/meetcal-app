import * as Effect from 'effect/Effect';

import type { MeetName } from '@/data/types/meet';
import { scheduleResource } from '@/lib/database/schedule-resource';
import { logged } from '@/lib/device-storage';
import { promised } from '@/lib/effects';
import type { Schedule } from '@/types/schedule';

export interface LatestSchedule {
  schedule: Schedule;
  isCurrent: boolean;
}

const storedSchedule = (meet: MeetName) =>
  scheduleResource.loadCached(meet).pipe(
    Effect.catch(() => Effect.succeed(null)),
    Effect.map((cached): LatestSchedule => ({ schedule: cached?.data ?? [], isCurrent: false })),
  );

export const latestSchedule = (meet: MeetName) =>
  scheduleResource.revalidate(meet).pipe(
    Effect.map(({ data }): LatestSchedule => ({ schedule: data, isCurrent: true })),
    Effect.catch((failure) =>
      logged('Could not fetch the schedule; reading the cached copy', 'warn')(failure).pipe(Effect.andThen(storedSchedule(meet))),
    ),
  );

export function readLatestSchedule(meet: MeetName): Promise<LatestSchedule> {
  return promised(latestSchedule(meet));
}
