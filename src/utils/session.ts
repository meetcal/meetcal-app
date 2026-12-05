import { MeetName } from "@/data/types/meet";
import { canonicalizePlatform } from "@/lib/athletes";

export function getSavedSessionsKey(userId: string): string {
  return `@saved_sessions_${userId}`;
}

export function generateSessionId(
  meet: MeetName,
  sessionNumber: number | string,
  platform: string,
): string {
  return `${meet}-${sessionNumber}-${canonicalizePlatform(platform)}`.replace(/\s+/g, "-");
}

export function getAllSavedSessionsKeys(userId: string): string[] {
  return [
    getSavedSessionsKey(userId),
    `savedSessions_${userId}`,
    `@savedSessions_${userId}`,
    `sessions_${userId}`,
  ];
}

export function makeLookupKey(
  sessionNumber: number | string,
  platform: string,
): string {
  const normalizedSession = String(sessionNumber).replace(/\s+/g, "-");
  const normalizedPlatform = canonicalizePlatform(platform).replace(/\s+/g, "-");
  return `${normalizedSession}-${normalizedPlatform}`;
}
