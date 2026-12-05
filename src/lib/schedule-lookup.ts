import { isSamePlatform } from '@/lib/athletes';
import type { DaySchedule, PlatformSlot, Schedule, Session } from '@/types/schedule';
import { resolveWeighInTime } from '@/utils/time';

export interface SessionPlatformMatch {
  day: DaySchedule;
  session: Session;
  platform: PlatformSlot | null;
}

export function findSessionPlatform(
  schedule: Schedule,
  sessionNumber: number,
  platform: string | null | undefined,
): SessionPlatformMatch | null {
  for (const day of schedule) {
    const session = day.sessions.find((s) => s.number === sessionNumber);
    if (!session) continue;
    const platformRow =
      session.platforms.find((p) => isSamePlatform(p.platform, platform)) ?? null;
    return { day, session, platform: platformRow };
  }
  return null;
}

export function platformSessionTimes(
  session: Pick<Session, 'startTime' | 'weighInTime'>,
  platform: Pick<PlatformSlot, 'platformStartTime' | 'platformWeighInTime'> | null | undefined,
): { startTime: string; weighInTime: string } {
  const startTime = (platform ? platform.platformStartTime : undefined) ?? session.startTime ?? '';
  const published =
    platform?.platformWeighInTime !== undefined
      ? platform.platformWeighInTime
      : startTime === session.startTime
        ? session.weighInTime
        : '';
  return { startTime, weighInTime: resolveWeighInTime(startTime, published) };
}
