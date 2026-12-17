import { useMemo } from "react";

import { knownMeetZone, type MeetZone, type MeetZoneSource } from "@/utils/timezone";

export function useMeetZone(meet: MeetZoneSource | null | undefined): MeetZone | null {
  const zone = knownMeetZone(meet);
  const timeZoneIdentifier = zone?.timeZoneIdentifier;
  const abbreviation = zone?.abbreviation;
  return useMemo(
    () =>
      timeZoneIdentifier === undefined || abbreviation === undefined
        ? null
        : { timeZoneIdentifier, abbreviation },
    [timeZoneIdentifier, abbreviation],
  );
}
