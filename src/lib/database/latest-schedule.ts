import type { MeetName } from '@/data/types/meet';
import { getMeetData } from '@/lib/database/meet-data-reads';
import { fetchSchedule } from '@/lib/database/queries';
import type { Schedule } from '@/types/schedule';

export interface LatestSchedule {
  schedule: Schedule;
  isCurrent: boolean;
}

export async function readLatestSchedule(meet: MeetName): Promise<LatestSchedule> {
  try {
    return { schedule: await fetchSchedule(meet), isCurrent: true };
  } catch (error) {
    console.warn('Could not fetch the schedule; reading the cached copy', error);
    const meetData = await getMeetData(meet).catch(() => null);
    return { schedule: meetData?.schedule ?? [], isCurrent: false };
  }
}
