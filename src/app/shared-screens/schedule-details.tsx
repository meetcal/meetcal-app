import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { AtlasHook } from "@/components/atlas/AtlasHook";
import { AthletePane } from "@/components/athlete-pane/AthletePane";
import { AthleteSplitView } from "@/components/athlete-pane/AthleteSplitView";
import HeaderSection from "@/components/schedule-details/HeaderSection";
import SessionAthletes from "@/components/schedule-details/SessionAthletes";
import { showToast } from "@/lib/toast";
import { ThemedView } from "@/components/ui/ThemedView";
import { useSelectedMeet } from "@/contexts/SelectedMeetContext";
import { MeetName } from "@/data/types/meet";
import { useAppColors } from "@/hooks/useAppColors";
import { useSessionAthletes } from "@/hooks/useMeetAthletes";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useScheduleData } from "@/hooks/useScheduleData";
import { tappedSelection, type AthleteSelection } from "@/lib/athlete-selection";
import { findSessionPlatform, platformSessionTimes } from "@/lib/schedule-lookup";
import { generateSessionId } from "@/utils/session";
import { resolveWeighInTime } from "@/utils/time";
import * as Effect from "effect/Effect";
import { Stack, useLocalSearchParams } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useAthletePaneLayout, useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { useShownAthlete } from "@/hooks/useShownAthlete";
import { findLinkedAthlete, toSessionAthletesByPlatform } from "@/lib/session-athletes-view";
import { sessionDetailsReturnPath } from "@/utils/deepLinks";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const REFRESH_FAILED_MESSAGE = "Failed to refresh session athletes. Please try again.";

export default function SessionDetailsScreen() {
  const screenInsets = useScreenHorizontalInsets();
  const insets = useSafeAreaInsets();
  const colors = useAppColors();
  const { selectedMeet } = useSelectedMeet();

  const rawParams = useLocalSearchParams<{
    id?: string;
    sessionNumber?: string;
    platform?: string;
    weightClass?: string;
    startTime?: string;
    weighInTime?: string;
    date?: string;
    athleteName?: string;
    athleteMemberId?: string;
    meet?: MeetName;
  }>();

  const params = {
    id: rawParams.id || "",
    sessionNumber: rawParams.sessionNumber || "",
    platform: rawParams.platform || "",
    weightClass: rawParams.weightClass || "",
    startTime: rawParams.startTime || "",
    weighInTime: rawParams.weighInTime || "",
    date: rawParams.date || "",
    athleteName: rawParams.athleteName,
    meet: rawParams.meet || selectedMeet || "",
  };

  const parsedSessionNumber = params.sessionNumber
    ? parseInt(params.sessionNumber, 10)
    : NaN;
  const {
    schedule: currentSchedule,
    scheduleRefreshed,
  } = useScheduleData((params.meet || null) as MeetName | null);
  const athletesState = useSessionAthletes(
    (params.meet || null) as MeetName | null,
    parsedSessionNumber,
    params.platform,
  );
  const { athletes: sessionAthletes, athletesRefreshed } = athletesState;
  const paneLayout = useAthletePaneLayout({ hasAthletes: sessionAthletes.length > 0 });

  const [selection, setSelection] = useState<AthleteSelection | null>(null);
  const selectTapped = useCallback(
    (key: string) => setSelection((current) => tappedSelection(current, key)),
    [],
  );
  const listedAthletes = useMemo(
    () => toSessionAthletesByPlatform(params.platform, sessionAthletes)[params.platform] ?? [],
    [params.platform, sessionAthletes],
  );
  const { athlete: shownAthlete, isAutomatic, ...shown } = useShownAthlete({
    athletes: listedAthletes,
    selection,
    onSelect: setSelection,
    fallback:
      findLinkedAthlete(listedAthletes, {
        name: params.athleteName,
        memberId: rawParams.athleteMemberId,
      }) ??
      listedAthletes[0] ??
      null,
  });

  const sessionMatch = useMemo(
    () => findSessionPlatform(currentSchedule, parsedSessionNumber, params.platform),
    [currentSchedule, parsedSessionNumber, params.platform],
  );

  const sessionWeightClass =
    sessionMatch?.platform?.weightClass || params.weightClass;
  const sessionDate = sessionMatch?.day.date || `Session ${params.sessionNumber}`;
  const { startTime: platformStartTime, weighInTime: platformWeighInTime } = useMemo(() => {
    if (sessionMatch) {
      return platformSessionTimes(sessionMatch.session, sessionMatch.platform);
    }
    return {
      startTime: params.startTime,
      weighInTime: resolveWeighInTime(params.startTime, params.weighInTime),
    };
  }, [sessionMatch, params.startTime, params.weighInTime]);
  const sessionFullDate = sessionMatch?.day.fullDate || params.date;

  const sessionRefreshed = useMemo(
    () =>
      Effect.all([scheduleRefreshed, athletesRefreshed], { concurrency: "unbounded" }).pipe(
        Effect.map(([, hasLatestAthletes]) => {
          if (!hasLatestAthletes) showToast({ type: "error", message: REFRESH_FAILED_MESSAGE });
        }),
      ),
    [athletesRefreshed, scheduleRefreshed],
  );
  const { refreshing, onRefresh } = usePullToRefresh(sessionRefreshed);

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          headerTitle: sessionDate,
        }}
      />

      <AthleteSplitView
        layout={paneLayout}
        pane={
          shownAthlete ? (
            <AthletePane
              athlete={shownAthlete}
              {...shown}
              isAutomatic={isAutomatic && params.athleteName === undefined}
              session={null}
              returnPath={sessionDetailsReturnPath({
                meet: params.meet,
                sessionNumber: parsedSessionNumber,
                platform: params.platform,
              })}
              bottomInset={insets.bottom + 20}
            />
          ) : null
        }
      >
        <ScrollView
          contentContainerStyle={[styles.scrollContent, { paddingTop: 16 }]}
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.text}
            />
          }
        >
          <View style={[styles.content, { backgroundColor: colors.background }]}>
            <HeaderSection
              sessionNumber={params.sessionNumber}
              platform={params.platform}
              weightClass={params.weightClass}
              startTime={params.startTime}
              meet={params.meet}
              currentSchedule={currentSchedule}
              sessionId={generateSessionId(
                params.meet,
                params.sessionNumber,
                params.platform,
              )}
              sessionDate={sessionDate}
              sessionWeightClass={sessionWeightClass || params.weightClass}
              platformStartTime={platformStartTime}
              platformWeighInTime={platformWeighInTime}
              sessionFullDate={sessionFullDate}
              athleteName={params.athleteName}
            />
            <SessionAthletes
              sessionNumber={parsedSessionNumber}
              platform={params.platform}
              meetId={params.meet as MeetName}
              athletesState={athletesState}
              selection={
                paneLayout.showsPane
                  ? { selectedKey: selection?.key ?? null, onSelect: selectTapped }
                  : null
              }
            />
            <AtlasHook surface="app_session_details" meetName={params.meet} />
          </View>
        </ScrollView>
      </AthleteSplitView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingBottom: 32,
  },
});
