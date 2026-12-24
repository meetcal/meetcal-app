import type { AthleteRequest } from "@/lib/api/results-api";
import { sessionAthletesStyles as styles } from "@/components/schedule-details/sessionAthletesStyles";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { PremiumUnlockBadge } from "@/components/ui/PremiumUnlockBadge";
import { ThemedText } from "@/components/ui/ThemedText";
import type { AthleteBests } from "@/data/types/athletes";
import type { AppColors } from "@/hooks/useAppColors";
import { formatReferenceKg, MISSING_REFERENCE_VALUE } from "@/lib/reference-values";
import { athleteWeightClassLabel } from "@/lib/start-list-utils";
import type { SessionAthlete } from "@/types/schedule-details";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

function BestStat({
  label,
  value,
  labelColor,
}: {
  label: string;
  value: number | null | undefined;
  labelColor: string;
}) {
  return (
    <View style={styles.statItem}>
      <ThemedText style={[styles.statLabel, { color: labelColor }]}>
        {label}
      </ThemedText>
      <ThemedText style={styles.statValue}>
        {formatReferenceKg(value)}
      </ThemedText>
    </View>
  );
}

function LockedBests({ onPress, labelColor }: { onPress: () => void; labelColor: string }) {
  const labelStyle = [styles.statLabel, styles.premiumStatLabel, { color: labelColor }];
  return (
    <Pressable
      style={({ pressed }) => [styles.premiumStatsContainer, pressed && { opacity: 0.8 }]}
      onPress={onPress}
    >
      <View style={styles.premiumLabelsRow}>
        <ThemedText style={labelStyle}>Best Sn</ThemedText>
        <ThemedText style={labelStyle}>Best CJ</ThemedText>
        <ThemedText style={labelStyle}>Best Total</ThemedText>
      </View>
      <PremiumUnlockBadge />
    </Pressable>
  );
}

export function SessionAthleteRow({
  athlete,
  bests,
  isSubscribed,
  isLast,
  isSelected,
  colors,
  onSelect,
  onUnlockBests,
  onSeeAllResults,
}: {
  athlete: SessionAthlete;
  bests: AthleteBests | undefined;
  isSubscribed: boolean;
  isLast: boolean;
  isSelected: boolean;
  colors: AppColors;
  onSelect: (() => void) | null;
  onUnlockBests: () => void;
  onSeeAllResults: (request: AthleteRequest) => void;
}) {
  const detailColor = isSelected ? colors.text : colors.secondaryText;
  const rowStyle = [
    styles.athleteSection,
    !isLast && {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
  ];
  const content = (
    <>
      <View style={styles.athleteHeader}>
        <ThemedText style={styles.athleteName}>{athlete.name}</ThemedText>
      </View>
      <ThemedText style={[styles.athleteDetail, { color: detailColor }]}>
        Age:{" "}{athlete.age > 0 ? athlete.age : MISSING_REFERENCE_VALUE}{" "}| Weight Class:{" "}
        {athleteWeightClassLabel(athlete)}
      </ThemedText>
      <ThemedText style={[styles.athleteDetail, { color: detailColor }]}>
        {athlete.club}
      </ThemedText>

      <View style={styles.statsRow}>
        <View style={styles.statItem}>
          <ThemedText style={[styles.statLabel, { color: detailColor }]}>
            Entry Total
          </ThemedText>
          <ThemedText style={styles.statValue}>{formatReferenceKg(athlete.entryTotal)}</ThemedText>
        </View>
        {isSubscribed ? (
          <>
            <BestStat label="Best Sn" value={bests?.snatch_best} labelColor={detailColor} />
            <BestStat label="Best CJ" value={bests?.cj_best} labelColor={detailColor} />
            <BestStat label="Best Total" value={bests?.total} labelColor={detailColor} />
          </>
        ) : (
          <LockedBests onPress={onUnlockBests} labelColor={detailColor} />
        )}
      </View>

      {isSubscribed && onSelect === null ? (
        <Pressable
          style={({ pressed }) => [styles.meetResultsButton, pressed && { opacity: 0.8 }]}
          onPress={() => onSeeAllResults({ name: athlete.name, membership: athlete.memberId })}
        >
          <ThemedText style={styles.meetResultsText}>See All Meet Results</ThemedText>
          <IconSymbol name="chevron.right" size={13} color={colors.link} />
        </Pressable>
      ) : null}
    </>
  );

  if (onSelect === null) return <View style={rowStyle}>{content}</View>;
  return (
    <Pressable
      testID="session-athlete-row"
      onPress={onSelect}
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected }}
      style={({ pressed }) => [
        rowStyle,
        pressed && { backgroundColor: colors.pressed },
        isSelected && { backgroundColor: colors.selectedRow },
      ]}
    >
      {content}
    </Pressable>
  );
}
