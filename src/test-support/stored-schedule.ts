import AsyncStorage from "@react-native-async-storage/async-storage";

import type { MeetName } from "@/data/types/meet";
import { scheduleResource } from "@/lib/database/schedule-resource";
import type { Schedule } from "@/types/schedule";

export async function storeSchedule(meet: MeetName, schedule: Schedule): Promise<void> {
  await scheduleResource.publishFresh(schedule, meet);
}

export async function rawStoredSchedule(meet: string): Promise<unknown> {
  const raw = await AsyncStorage.getItem(`meetcal_schedule_${meet}`);
  return raw === null ? null : JSON.parse(raw);
}
