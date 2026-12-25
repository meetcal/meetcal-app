import type { MeetName } from "@/data/types/meet";
import { scheduleResource } from "@/lib/database/schedule-resource";
import { storedJson } from "@/test-support/stored";
import type { Schedule } from "@/types/schedule";

export async function storeSchedule(meet: MeetName, schedule: Schedule): Promise<void> {
  await scheduleResource.publishFresh(schedule, meet);
}

export function rawStoredSchedule(meet: string): unknown {
  return storedJson(`meetcal_schedule_${meet}`) ?? null;
}
