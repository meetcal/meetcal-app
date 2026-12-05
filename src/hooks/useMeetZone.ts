import { useMemo } from "react";

import type { MeetZone } from "@/utils/timezone";

export function useMeetZone(time: MeetZone | null | undefined): MeetZone | null {
  const timeZoneIdentifier = time?.timeZoneIdentifier;
  const abbreviation = time?.abbreviation;
  return useMemo(
    () =>
      timeZoneIdentifier === undefined && abbreviation === undefined
        ? null
        : { timeZoneIdentifier: timeZoneIdentifier ?? "", abbreviation: abbreviation ?? "" },
    [timeZoneIdentifier, abbreviation],
  );
}
