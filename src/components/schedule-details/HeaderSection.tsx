import { PlatformBadge } from "@/components/schedule-details/PlatformBadge";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { showToast } from "@/lib/toast";
import { useSavedSessions } from "@/contexts/SavedSessionsContext";
import { useSelectedMeet } from "@/contexts/SelectedMeetContext";
import { useAppColors } from "@/hooks/useAppColors";
import { useRequirePremium } from "@/hooks/useRequirePremium";
import { hasCalendarTimes } from "@/lib/calendar-export";
import { reviewRequestedAfterFirstSave } from "@/lib/review-prompt";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { DaySchedule, Session } from "@/types/schedule";
import { HeaderSectionProps } from "@/types/schedule-details";
import { CalendarDestinationPickerModal } from "@/components/calendar/CalendarDestinationPickerModal";
import { useCalendarSessionsExport } from "@/hooks/useCalendarSessionsExport";
import {
  sessionDetailsReturnPath,
} from "@/utils/deepLinks";
import { knownMeetZone, meetTimeZoneLabel } from "@/utils/timezone";
import { PREMIUM_SIGN_IN_MESSAGE } from "@/lib/premium-access";
import { useRouter } from "expo-router";
import * as Effect from "effect/Effect";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Palette } from "@/constants/Palette";

const HeaderSection: React.FC<HeaderSectionProps> = ({
  sessionNumber,
  platform,
  weightClass,
  meet,
  currentSchedule,
  sessionId,
  sessionWeightClass,
  platformStartTime,
  platformWeighInTime,
  sessionFullDate,
  athleteName,
}) => {
  const router = useRouter();
  const colors = useAppColors();
  const { sessionSaved, sessionRemoved, isSessionSaved } = useSavedSessions();
  const { meetDetails, availableMeets } = useSelectedMeet();
  const { requirePremium, requireCalendarExport, requireAuth, access } = useRequirePremium();
  const isSubscribed = access === "granted";
  const calendarExport = useCalendarSessionsExport();

  const timeZoneAbbr = useMemo(() => {
    const details =
      meetDetails?.name === meet
        ? meetDetails
        : availableMeets.find((candidate) => candidate.name === meet);
    return meetTimeZoneLabel(knownMeetZone(details), sessionFullDate);
  }, [meetDetails, availableMeets, meet, sessionFullDate]);

  const isSaved = isSessionSaved(sessionId);

  const showSaveAlert = (action: "save" | "remove") => {
    const message =
      action === "save"
        ? `Session ${sessionNumber} saved to your list`
        : `Session ${sessionNumber} removed from your list`;

    showToast({ type: "success", message });
  };

  const returnPath = sessionDetailsReturnPath({
    meet,
    sessionNumber: Number(sessionNumber),
    platform,
  });

  const removalShown = Effect.map(sessionRemoved(sessionId), (removed) => {
    if (removed) showSaveAlert("remove");
    else showToast({ type: "error", message: "Failed to remove saved session. Please try again." });
  });

  const saveShown = Effect.fnUntraced(function* (session: SavedSession) {
    if (!(yield* sessionSaved(session))) {
      showToast({ type: "error", message: "Failed to save session. Please try again." });
      return;
    }
    showSaveAlert("save");
    yield* reviewRequestedAfterFirstSave;
  });

  const handleSavePress = () => {
    const isAllowed = requireAuth({
      feature: "save-session",
      message: "Sign in to save sessions and sync them across your devices.",
      returnPath,
    });
    if (!isAllowed) return;

    if (isSaved) {
      Effect.runFork(removalShown);
    } else {
      const sessionDay = currentSchedule.find((day: DaySchedule) =>
        day.sessions.some((s: Session) => s.number === parseInt(sessionNumber)),
      );

      if (!sessionDay) {
        console.error("Session day not found in schedule");
        showToast({
          type: "error",
          message: "Unable to save: session not found. Please try again.",
        });
        return;
      }

      Effect.runFork(saveShown({
        id: sessionId,
        sessionNumber: Number(sessionNumber),
        platform: platform,
        weightClass: sessionWeightClass || weightClass,
        startTime: platformStartTime,
        weighInTime: platformWeighInTime,
        date: sessionDay.fullDate,
        athleteNames: athleteName ? [athleteName] : undefined,
        meet: meet,
      }));
    }
  };

  const addToCalendar = () => {
    if (!requireCalendarExport(returnPath)) return;

    if (!hasCalendarTimes(sessionFullDate, platformStartTime)) {
      showToast({
        type: "info",
        message: "This session has no scheduled time yet to add to your calendar.",
      });
      return;
    }

    calendarExport.exportSessions(
      [
        {
          date: sessionFullDate,
          startTime: platformStartTime,
          weighInTime: platformWeighInTime,
          sessionNumber: sessionNumber,
          platform: platform,
          weightClass: sessionWeightClass,
          meet: meet,
        },
      ],
      { confirm: false },
    );
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.card }]}>
      <View style={[styles.section, { borderBottomColor: colors.border }]}>
        <ThemedText style={[styles.sessionSummary, { color: colors.text }]}>
          Session{" "}
          {sessionNumber}
          {" "}
          •{" "}
          {platformStartTime || "TBD"}
          {platformStartTime && timeZoneAbbr ? ` ${timeZoneAbbr}` : ""}
        </ThemedText>
      </View>

      <View style={[styles.section, { borderBottomColor: colors.border }]}>
        <View style={styles.platformWeightRow}>
          <PlatformBadge platform={platform} />
          <ThemedText style={[styles.inlineValue, { color: colors.text }]}>
            {sessionWeightClass}
          </ThemedText>
        </View>
      </View>

      <View style={styles.buttonContainer}>
        <Pressable
          style={({ pressed }) => [
            styles.saveButton,
            pressed && styles.saveButtonPressed,
          ]}
          onPress={handleSavePress}
        >
          <ThemedText style={styles.saveButtonText}>
            {isSaved ? "Unsave Session" : "Save Session"}
          </ThemedText>
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.calendarButton,
            pressed && styles.calendarButtonPressed,
          ]}
          onPress={addToCalendar}
        >
          <ThemedText style={styles.calendarButtonText}>
            Add to Calendar
          </ThemedText>
        </Pressable>
      </View>

      <View
        style={[
          styles.section,
          styles.lastSection,
          styles.sectionTopDivider,
          { borderTopColor: colors.border },
        ]}
      >
        <View style={styles.premiumButtonsRow}>
          <Pressable
            style={({ pressed }) => [
              styles.premiumButton,
              !isSubscribed && styles.premiumButtonDisabled,
              pressed && { opacity: 0.8 },
            ]}
            onPress={() => {
              if (
                !requirePremium({
                  feature: "qualifying-totals",
                  message: PREMIUM_SIGN_IN_MESSAGE,
                  returnPath,
                })
              ) {
                return;
              }
              router.push("/comp-data/new-qualifying-totals");
            }}
          >
            <ThemedText
              style={[
                styles.premiumButtonText,
                { color: isSubscribed ? colors.text : colors.secondaryText },
              ]}
            >
              Qualifying Totals
            </ThemedText>
            <IconSymbol
              name="chevron.right"
              size={13}
              color={isSubscribed ? colors.link : colors.secondaryText}
            />
          </Pressable>

          <View
            style={[styles.verticalDivider, { backgroundColor: colors.border }]}
          />

          <Pressable
            style={({ pressed }) => [
              styles.premiumButton,
              !isSubscribed && styles.premiumButtonDisabled,
              pressed && { opacity: 0.8 },
            ]}
            onPress={() => {
              if (
                !requirePremium({
                  feature: "attempt-estimator",
                  message: PREMIUM_SIGN_IN_MESSAGE,
                  returnPath,
                })
              ) {
                return;
              }
              router.push({
                pathname: "/shared-screens/attempt-estimator",
                params: {
                  sessionNumber: sessionNumber,
                  platform: platform,
                  meet: meet,
                },
              });
            }}
          >
            <ThemedText
              style={[
                styles.premiumButtonText,
                { color: isSubscribed ? colors.text : colors.secondaryText },
              ]}
            >
              Attempt Estimator
            </ThemedText>
            <IconSymbol
              name="chevron.right"
              size={13}
              color={isSubscribed ? colors.link : colors.secondaryText}
            />
          </Pressable>
        </View>
      </View>
      <CalendarDestinationPickerModal
        visible={calendarExport.picker.visible}
        title="Choose Calendar"
        destinations={calendarExport.picker.destinations}
        onClose={calendarExport.picker.onClose}
        onSelect={(destination) => {
          void calendarExport.picker.onSelect(destination);
        }}
        isLoading={calendarExport.picker.isLoading}
      />
    </View>
  );
};

export default HeaderSection;

const styles = StyleSheet.create({
  card: {
    borderRadius: 10,
    marginBottom: 16,
    overflow: "hidden",
  },
  section: {
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sessionSummary: {
    fontSize: 17,
    fontWeight: "600",
  },
  platformWeightRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  inlineValue: {
    fontSize: 15,
    fontWeight: "500",
  },
  buttonContainer: {
    padding: 16,
    gap: 12,
    flexDirection: "row",
  },
  saveButton: {
    backgroundColor: Palette.systemBlue,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    flex: 1,
  },
  saveButtonPressed: {
    opacity: 0.8,
  },
  saveButtonText: {
    color: Palette.white,
    fontSize: 15,
    fontWeight: "600",
  },
  calendarButton: {
    backgroundColor: Palette.systemGreen,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    flex: 1,
  },
  calendarButtonPressed: {
    opacity: 0.8,
  },
  calendarButtonText: {
    color: Palette.white,
    fontSize: 15,
    fontWeight: "600",
  },
  lastSection: {
    borderBottomWidth: 0,
  },
  sectionTopDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  premiumButtonsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  premiumButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
  },
  premiumButtonDisabled: {
    opacity: 0.55,
  },
  premiumButtonText: {
    fontSize: 15,
    flex: 1,
  },
  verticalDivider: {
    width: 1,
    height: 24,
    marginHorizontal: 8,
  },
});
