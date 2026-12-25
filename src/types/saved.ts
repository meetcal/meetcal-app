import { MeetName } from "@/data/types/meet";
import type { SavedSession } from "@/lib/saved-sessions-store";
import type { MeetZone } from "@/utils/timezone";

export type SessionScheduleLookup = {
    displayDate: string;
    fullDate: string;
    startTime: string;
    weighInTime: string;
    weightClass: string;
};

export interface SessionCardProps {
  item: SavedSession;
  selectedMeet: MeetName | null;
  onPress: (session: SavedSession) => void;
  sessionLookupByMeet: Map<MeetName, Map<string, SessionScheduleLookup>>;
  allowedMeetNames: ReadonlySet<string>;
  meetZone: MeetZone | null;
}