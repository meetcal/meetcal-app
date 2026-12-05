import { MeetName } from "@/data/types/meet";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { generateSessionId } from "./session";

export type PreMeetSavedSession = Omit<SavedSession, "meet"> & {
  meet?: MeetName;
};

export function migrateSessionsToMeetSpecific(
  sessions: readonly unknown[],
  currentMeet: MeetName,
): SavedSession[] {
  const candidates = sessions.filter(
    (session): session is PreMeetSavedSession =>
      !!session && typeof session === "object" && !Array.isArray(session),
  );
  return candidates.map((session) => ({
    ...session,
    meet: session.meet || currentMeet,
    id: generateSessionId(
      session.meet || currentMeet,
      session.sessionNumber,
      session.platform,
    ),
  }));
}
