import { MeetName } from "@/data/types/meet";
import type { SavedSession } from "@/lib/saved-sessions-store";
import type { MeetZone } from "@/utils/timezone";

export interface LegacySavedSession extends SavedSession {
    athleteName?: string;
  }
  
export type SessionScheduleLookup = {
    displayDate: string;
    fullDate: string;
    startTime: string;
    weighInTime: string;
    weightClass: string;
};

export interface SessionCardProps {
  item: LegacySavedSession;
  selectedMeet: MeetName | null;
  onPress: (session: LegacySavedSession) => void;
  sessionLookupByMeet: Map<MeetName, Map<string, SessionScheduleLookup>>;
  allowedMeetNames: ReadonlySet<string>;
  meetZone: MeetZone | null;
}