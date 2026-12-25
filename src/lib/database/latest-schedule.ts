import type { MeetName } from '@/data/types/meet';
import { scheduleResource } from '@/lib/database/schedule-resource';
import type { Schedule } from '@/types/schedule';

export interface LatestSchedule {
  schedule: Schedule;
  isCurrent: boolean;
}

export async function readLatestSchedule(meet: MeetName): Promise<LatestSchedule> {
  try {
    return { schedule: (await scheduleResource.revalidate(meet)).data, isCurrent: true };
  } catch (error) {
    console.warn('Could not fetch the schedule; reading the cached copy', error);
    const cached = await scheduleResource.loadCached(meet).catch(() => null);
    return { schedule: cached?.data ?? [], isCurrent: false };
  }
}
