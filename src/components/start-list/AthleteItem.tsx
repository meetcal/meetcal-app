import { IconSymbol } from "@/components/ui/IconSymbol";
import type { AthleteRequest } from "@/lib/api/results-api";
import { ThemedText } from "@/components/ui/ThemedText";
import { useExpandedRow } from "@/contexts/ExpandedIdContext";
import type { MeetName } from "@/data/types/meet";
import { getLastYearBests, type YearBests } from "@/lib/start-list-api";
import {
  athleteSessionLinkParams,
  athleteSessionTimes,
  formatSessionDisplayDate,
  getChevronIcon,
} from "@/lib/start-list-utils";
import { meetTimeZoneLabel, type MeetZone } from "@/utils/timezone";
import { AthleteItemProps } from "@/types/start-list";
import React, {
  useCallback,
  useEffect,
  useState,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { Colors } from "@/constants/Colors";
import { Palette } from "@/constants/Palette";

export interface AthleteRowProps extends AthleteItemProps {
  currentTheme: "light" | "dark";
  validMeet: MeetName | null;
  meetZone: MeetZone | null;
  isSubscribed: boolean | null;
  onSeeAllResults: (request: AthleteRequest) => void;
}

export const AthleteItem = React.memo(function AthleteItem({
  athlete,
  router,
  getSessionDetails,
  onExpand,
  index,
  currentTheme,
  validMeet,
  meetZone,
  isSubscribed,
  onSeeAllResults,
}: AthleteRowProps) {
  const expandKey = `${athlete.memberId}_${athlete.name}`;
  const { isExpanded, toggle } = useExpandedRow(expandKey);
  const onPress = useCallback(() => {
    const willExpand = toggle();
    if (willExpand && onExpand && index != null) {
      setTimeout(() => onExpand(index), 50);
    }
  }, [toggle, onExpand, index]);
  const [rowBests, setRowBests] = useState<{
    name: string;
    bests: YearBests | null;
  } | null>(null);
  const yearBests =
    rowBests?.name === athlete.name ? rowBests.bests : null;
  const loadingBests = yearBests === null;

  const colors = Colors[currentTheme];

  useEffect(() => {
    if (!isExpanded || isSubscribed !== true) return;
    let cancelled = false;
    const name = athlete.name;
    const handle = requestIdleCallback(
      () => {
        if (cancelled) return;
        setRowBests({ name, bests: null });
        getLastYearBests(name)
          .then((bests) => {
            if (cancelled) return;
            setRowBests({ name, bests });
          })
          .catch((err) => {
            if (cancelled) return;
            if (__DEV__)
              console.warn("[AthleteItem] getLastYearBests failed", err);
            setRowBests({
              name,
              bests: { bestSnatch: 0, bestCJ: 0, bestTotal: 0 },
            });
          });
      },
      { timeout: 500 },
    );
    return () => {
      cancelled = true;
      cancelIdleCallback(handle);
    };
  }, [isExpanded, isSubscribed, athlete.name]);

  const sessionTimes = athlete.session
    ? athleteSessionTimes(athlete, getSessionDetails)
    : null;

  const handleSessionPress = useCallback(() => {
    const params = athleteSessionLinkParams(
      athlete,
      athleteSessionTimes(athlete, getSessionDetails),
      validMeet,
    );
    if (!params) return;
    router.push({ pathname: "/shared-screens/schedule-details", params });
  }, [athlete, getSessionDetails, router, validMeet]);

  const formatSessionTime = (time: string | undefined | null) => {
    if (!time || !validMeet) return "TBD";
    const label = meetTimeZoneLabel(meetZone, sessionTimes?.date);
    return label ? `${time} ${label}` : time;
  };

  const handleSeeAllResults = useCallback(() => {
    onSeeAllResults({ name: athlete.name, membership: athlete.memberId });
  }, [onSeeAllResults, athlete.name, athlete.memberId]);

  return (
    <View style={[styles.athleteCard, { backgroundColor: colors.card }]}>
      <Pressable
        style={({ pressed }) => [
          styles.athleteButton,
          pressed && { backgroundColor: colors.pressed },
        ]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ expanded: isExpanded }}
      >
        <ThemedText style={styles.athleteName}>{athlete.name}</ThemedText>
        <IconSymbol
          name={getChevronIcon(isExpanded ? "down" : "right")}
          size={20}
          color={colors.secondaryText}
        />
      </Pressable>
      {isExpanded && (
        <Animated.View
          entering={FadeIn.duration(160)}
          style={[styles.detailsContainer, { borderTopColor: colors.border }]}
        >
          {athlete.session && (
            <>
              <Pressable
                style={({ pressed }) => [
                  styles.detailRow,
                  styles.sessionLink,
                  pressed && { backgroundColor: colors.pressed },
                ]}
                onPress={handleSessionPress}
              >
                <ThemedText
                  style={[styles.detailLabel, { color: colors.secondaryText }]}
                >
                  Session:
                </ThemedText>
                <View style={styles.sessionValueContainer}>
                  <ThemedText
                    style={[styles.detailValue, { color: colors.link }]}
                  >
                    Session{" "}
                    {athlete.session.number}
                    {" "}
                    •{" "}
                    {athlete.session.platform}
                    {" "}
                    Platform
                  </ThemedText>
                  <IconSymbol
                    name={getChevronIcon("right")}
                    size={13}
                    color={colors.link}
                  />
                </View>
              </Pressable>
              {(athlete.session.displayDate != null ||
                getSessionDetails(athlete.session.number)) && (
                <View style={styles.detailRow}>
                  <ThemedText
                    style={[
                      styles.detailLabel,
                      { color: colors.secondaryText },
                    ]}
                  >
                    Date & Time:
                  </ThemedText>
                  <ThemedText style={styles.detailValue}>
                    {formatSessionDisplayDate(
                      athlete.session.displayDate ??
                        getSessionDetails(athlete.session.number)?.displayDate,
                      athlete.session.date ??
                        getSessionDetails(athlete.session.number)?.date,
                    )}
{" "}
                    •
{" "}
                    {formatSessionTime(sessionTimes?.startTime)}
                  </ThemedText>
                </View>
              )}
            </>
          )}
          <View style={[styles.detailRow, styles.wrappingDetailRow]}>
            <ThemedText
              style={[styles.detailLabel, { color: colors.secondaryText }]}
            >
              Club:
            </ThemedText>
            <View style={styles.wrappingDetailValue}>
              <ThemedText style={[styles.detailValue, styles.wrappingText]}>
                {athlete.club}
              </ThemedText>
            </View>
          </View>
          <View style={[styles.detailRow, styles.wrappingDetailRow]}>
            <ThemedText
              style={[styles.detailLabel, { color: colors.secondaryText }]}
            >
              Weight Class:
            </ThemedText>
            <View style={styles.wrappingDetailValue}>
              <ThemedText style={[styles.detailValue, styles.wrappingText]}>
                {athlete.weightClass}
              </ThemedText>
            </View>
          </View>
          <View style={styles.detailRow}>
            <ThemedText
              style={[styles.detailLabel, { color: colors.secondaryText }]}
            >
              Age:
            </ThemedText>
            <ThemedText style={styles.detailValue}>{athlete.age}</ThemedText>
          </View>
          <View style={styles.detailRow}>
            <ThemedText
              style={[styles.detailLabel, { color: colors.secondaryText }]}
            >
              Entry Total:
            </ThemedText>
            <ThemedText style={styles.detailValue}>
              {athlete.entryTotal}
              kg
            </ThemedText>
          </View>
          {isSubscribed && (
            <View
              style={[styles.statsContainer, { borderTopColor: colors.border }]}
            >
              <ThemedText
                style={[styles.statsTitle, { color: colors.secondaryText }]}
              >
                Bests From The Last Year
              </ThemedText>
              <View style={styles.statsRow}>
                {loadingBests ? (
                  <ActivityIndicator
                    size="small"
                    color={colors.secondaryText}
                  />
                ) : (
                  <>
                    <View style={styles.statItem}>
                      <ThemedText
                        style={[
                          styles.statLabel,
                          { color: colors.secondaryText },
                        ]}
                      >
                        Snatch
                      </ThemedText>
                      <ThemedText style={styles.statValue}>
                        {yearBests.bestSnatch > 0
                          ? `${yearBests.bestSnatch}kg`
                          : "—"}
                      </ThemedText>
                    </View>
                    <View style={styles.statItem}>
                      <ThemedText
                        style={[
                          styles.statLabel,
                          { color: colors.secondaryText },
                        ]}
                      >
                        CJ
                      </ThemedText>
                      <ThemedText style={styles.statValue}>
                        {yearBests.bestCJ > 0 ? `${yearBests.bestCJ}kg` : "—"}
                      </ThemedText>
                    </View>
                    <View style={styles.statItem}>
                      <ThemedText
                        style={[
                          styles.statLabel,
                          { color: colors.secondaryText },
                        ]}
                      >
                        Total
                      </ThemedText>
                      <ThemedText style={styles.statValue}>
                        {yearBests.bestTotal > 0
                          ? `${yearBests.bestTotal}kg`
                          : "—"}
                      </ThemedText>
                    </View>
                  </>
                )}
              </View>
            </View>
          )}
          <Pressable
            style={({ pressed }) => [
              styles.meetResultsButton,
              pressed && { opacity: 0.8 },
            ]}
            onPress={handleSeeAllResults}
          >
            <ThemedText style={styles.meetResultsText}>
              See All Meet Results
            </ThemedText>
            <IconSymbol
              name={getChevronIcon("right")}
              size={13}
              color={colors.link}
            />
          </Pressable>
        </Animated.View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  athleteCard: {
    borderRadius: 12,
    overflow: "hidden",
    shadowColor: Palette.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
    marginBottom: 12,
  },
  athleteButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
  },
  athleteName: {
    fontSize: 17,
    fontWeight: "400",
  },
  detailsContainer: {
    padding: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  wrappingDetailRow: { alignItems: "flex-start" },
  detailLabel: { fontSize: 15, minWidth: 95 },
  detailValue: { fontSize: 15, fontWeight: "500" },
  wrappingDetailValue: { flex: 1 },
  wrappingText: { textAlign: "right", flexWrap: "wrap" },
  sessionLink: { borderRadius: 8, marginHorizontal: -8, paddingHorizontal: 8 },
  sessionValueContainer: { flexDirection: "row", alignItems: "center", gap: 4 },
  statsContainer: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    position: "relative",
  },
  statsTitle: {
    fontSize: 16,
    fontWeight: "500",
    marginBottom: 8,
    textAlign: "center",
  },
  statsRow: {
    flexDirection: "row",
    gap: 16,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  statItem: { flex: 1, alignItems: "center" },
  statLabel: { fontSize: 13, marginBottom: 2, textAlign: "center" },
  statValue: { fontSize: 15, fontWeight: "500", textAlign: "center" },
  meetResultsButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  meetResultsText: { fontSize: 15, fontWeight: "500", color: Palette.systemBlue },
});
