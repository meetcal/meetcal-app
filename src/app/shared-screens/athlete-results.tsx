import { AthleteResultsList } from "@/components/athlete-results/AthleteResultsList";
import { athleteResultsStyles as styles } from "@/components/athlete-results/athleteResultsStyles";
import { MeetResultCard } from "@/components/athlete-results/MeetResultCard";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import { useAthleteResults } from "@/hooks/useAthleteResults";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { useScreenTiming } from "@/hooks/useScreenTiming";
import { athleteRequestOf, athleteResultsHref } from "@/lib/athlete-results-route";
import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import type { LifterChoice } from "@/data/types/athletes";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export default function AthleteResultsScreen() {
  return (
    <SubscriptionGate feature="athlete-results">
      <AthleteResultsContent />
    </SubscriptionGate>
  );
}

function AthleteResultsContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const router = useRouter();
  const { name, lifter, membership, other } = useLocalSearchParams<{
    name?: string;
    lifter?: string;
    membership?: string;
    other?: string;
  }>();
  const request = useMemo(
    () => athleteRequestOf({ name, lifter, membership, other }),
    [name, lifter, membership, other],
  );
  const insets = useSafeAreaInsets();
  const results = useAthleteResults(request);
  const { details, loadError, rowsSource, loadOutcome } = results;
  useScreenTiming("athlete-results", {
    source: loadOutcome === "shown" ? "network" : rowsSource === null ? null : "cache",
    failed: loadError !== null,
  });

  const chooseLifter = useCallback(
    (chosen: LifterChoice) => {
      if (request) router.push(athleteResultsHref({ name: request.name, lifter: chosen.id }));
    },
    [request, router],
  );
  const chooseOther = useCallback(() => {
    if (request) router.push(athleteResultsHref({ name: request.name, other: true }));
  }, [request, router]);

  if (!request) {
    return (
      <ThemedView style={styles.container}>
        <ThemedText>No athlete selected</ThemedText>
      </ThemedView>
    );
  }

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          headerTitle: details?.lifter?.name || request.name,
        }}
      />

      <AthleteResultsList
        athleteName={request.name}
        results={results}
        ResultCard={MeetResultCard}
        bottomInset={insets.bottom + 20}
        onChooseLifter={chooseLifter}
        onChooseOther={chooseOther}
      />
    </ThemedView>
  );
}
