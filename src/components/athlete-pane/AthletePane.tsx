import { AthleteFactsCard, type PaneSession } from "@/components/athlete-pane/AthleteFactsCard";
import { AthleteResultsList } from "@/components/athlete-results/AthleteResultsList";
import { CompactMeetResultCard } from "@/components/athlete-results/CompactMeetResultCard";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { useAthleteResults } from "@/hooks/useAthleteResults";
import { useLastYearBests } from "@/hooks/useLastYearBests";
import { useRequirePremium } from "@/hooks/useRequirePremium";
import type { AthleteRequest } from "@/lib/api/results-api";
import { PREMIUM_SIGN_IN_MESSAGE } from "@/lib/premium-access";
import { startListAthleteKey } from "@/lib/start-list-utils";
import type { SessionAthlete } from "@/types/schedule-details";
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

export function AthletePane({
  athlete,
  isAutomatic,
  session,
  returnPath,
  bottomInset,
}: {
  athlete: SessionAthlete;
  isAutomatic: boolean;
  session: PaneSession | null;
  returnPath: string;
  bottomInset: number;
}) {
  const colors = useAppColors();
  const { requirePremium, access } = useRequirePremium();
  const canSeeResults = access === "granted";
  const bests = useLastYearBests(athlete.name, canSeeResults);

  const athleteKey = startListAthleteKey(athlete);
  const [lifterPick, setLifterPick] = useState<{
    athleteKey: string;
    request: AthleteRequest;
  } | null>(null);
  const pickedRequest = lifterPick?.athleteKey === athleteKey ? lifterPick.request : null;
  const entryRequest = useMemo<AthleteRequest>(
    () => ({ name: athlete.name, membership: athlete.memberId }),
    [athlete.name, athlete.memberId],
  );
  const results = useAthleteResults(canSeeResults ? (pickedRequest ?? entryRequest) : null, {
    keepsForOffline: !isAutomatic,
  });

  const unlock = () => {
    requirePremium({ feature: "athlete-results", message: PREMIUM_SIGN_IN_MESSAGE, returnPath });
  };
  const pickLifter = (pick: Pick<AthleteRequest, "lifter" | "other">) => {
    setLifterPick({ athleteKey, request: { name: athlete.name, ...pick } });
  };

  const header = (
    <View style={styles.header}>
      <ThemedText style={styles.name}>{athlete.name}</ThemedText>
      <AthleteFactsCard
        athlete={athlete}
        session={session}
        access={access}
        bests={bests}
        onUnlock={unlock}
        colors={colors}
      />
      {pickedRequest ? (
        <Pressable
          onPress={() => setLifterPick(null)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.chooseAgain, pressed && styles.pressed]}
        >
          <ThemedText style={[styles.chooseAgainText, { color: colors.link }]}>
            Choose Another Lifter
          </ThemedText>
        </Pressable>
      ) : null}
    </View>
  );

  if (!canSeeResults) {
    return (
      <ScrollView
        key={athleteKey}
        contentContainerStyle={[styles.lockedContent, { paddingBottom: bottomInset }]}
        contentInsetAdjustmentBehavior="never"
      >
        {header}
      </ScrollView>
    );
  }

  return (
    <AthleteResultsList
      key={athleteKey}
      athleteName={athlete.name}
      results={results}
      header={header}
      ResultCard={CompactMeetResultCard}
      bottomInset={bottomInset}
      onChooseLifter={(lifter) => pickLifter({ lifter: lifter.id })}
      onChooseOther={() => pickLifter({ other: true })}
    />
  );
}

const styles = StyleSheet.create({
  header: {
    paddingTop: 16,
    gap: 10,
  },
  name: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "600",
  },
  chooseAgain: {
    alignItems: "center",
  },
  chooseAgainText: {
    fontSize: 15,
    fontWeight: "500",
  },
  pressed: {
    opacity: 0.8,
  },
  lockedContent: {
    paddingHorizontal: 16,
  },
});
