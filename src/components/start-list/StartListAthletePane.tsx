import { AthletePane } from "@/components/athlete-pane/AthletePane";
import { useExpandedId, useSetExpandedId } from "@/contexts/ExpandedIdContext";
import type { LiftResult } from "@/data/types/athletes";
import { useShownAthlete } from "@/hooks/useShownAthlete";
import { athleteSessionDateLabel, athleteSessionHref } from "@/lib/start-list-utils";
import type { SessionDetails } from "@/types/start-list";
import type { MeetZone } from "@/utils/timezone";
import { useRouter } from "expo-router";
import React from "react";

export function StartListAthletePane({
  athletes,
  getSessionDetails,
  meet,
  meetZone,
  returnPath,
  bottomInset,
}: {
  athletes: readonly LiftResult[];
  getSessionDetails: (sessionNumber: number) => SessionDetails | null;
  meet: string | null;
  meetZone: MeetZone | null;
  returnPath: string;
  bottomInset: number;
}) {
  const router = useRouter();
  const { athlete, isAutomatic } = useShownAthlete({
    athletes,
    selectedKey: useExpandedId(),
    onSelect: useSetExpandedId(),
  });
  if (!athlete) return null;

  const { session } = athlete;
  return (
    <AthletePane
      athlete={athlete}
      isAutomatic={isAutomatic}
      session={
        session
          ? {
              label: `Session ${session.number} • ${session.platform}`,
              dateLabel: athleteSessionDateLabel(athlete, getSessionDetails, meetZone),
              onPress: () => {
                const href = athleteSessionHref(athlete, getSessionDetails, meet);
                if (href) router.push(href);
              },
            }
          : null
      }
      returnPath={returnPath}
      bottomInset={bottomInset}
    />
  );
}
