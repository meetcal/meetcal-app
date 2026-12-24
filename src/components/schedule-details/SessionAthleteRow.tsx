import type { AthleteRequest } from "@/lib/api/results-api";
import { sessionAthletesStyles as styles } from "@/components/schedule-details/sessionAthletesStyles";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { PremiumUnlockBadge } from "@/components/ui/PremiumUnlockBadge";
import { ThemedText } from "@/components/ui/ThemedText";
import type { AthleteBests } from "@/data/types/athletes";
import type { AppColors } from "@/hooks/useAppColors";
import type { SessionAthlete } from "@/types/schedule-details";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

function BestStat({
  label,
  value,
  colors,
}: {
  label: string;
  value: number | null | undefined;
  colors: AppColors;
}) {
  return (
    <View style={styles.statItem}>
      <ThemedText style={[styles.statLabel, { color: colors.secondaryText }]}>
        {label}
      </ThemedText>
      <ThemedText style={styles.statValue}>
        {value == null ? "—" : `${value}kg`}
      </ThemedText>
    </View>
  );
}

function LockedBests({ onPress, colors }: { onPress: () => void; colors: AppColors }) {
  const labelStyle = [styles.statLabel, styles.premiumStatLabel, { color: colors.secondaryText }];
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
  return (
    <Pressable
      testID="session-athlete-row"
      disabled={onSelect === null}
      onPress={onSelect ?? undefined}
      accessible={onSelect !== null}
      accessibilityRole={onSelect ? "button" : undefined}
      accessibilityState={onSelect ? { selected: isSelected } : undefined}
      style={({ pressed }) => [
        styles.athleteSection,
        pressed && { backgroundColor: colors.pressed },
        isSelected && { backgroundColor: colors.selectedRow },
        !isLast && {
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        },
      ]}
    >
      <View style={styles.athleteHeader}>
        <ThemedText style={styles.athleteName}>{athlete.name}</ThemedText>
      </View>
      <ThemedText style={[styles.athleteDetail, { color: colors.secondaryText }]}>
        Age:{" "}{athlete.age}{" "}| Weight Class:{" "}{athlete.weightClass}
      </ThemedText>
      <ThemedText style={[styles.athleteDetail, { color: colors.secondaryText }]}>
        {athlete.club}
      </ThemedText>

      <View style={styles.statsRow}>
        <View style={styles.statItem}>
          <ThemedText style={[styles.statLabel, { color: colors.secondaryText }]}>
            Entry Total
          </ThemedText>
          <ThemedText style={styles.statValue}>{athlete.entryTotal}kg</ThemedText>
        </View>
        {isSubscribed ? (
          <>
            <BestStat label="Best Sn" value={bests?.snatch_best} colors={colors} />
            <BestStat label="Best CJ" value={bests?.cj_best} colors={colors} />
            <BestStat label="Best Total" value={bests?.total} colors={colors} />
          </>
        ) : (
          <LockedBests onPress={onUnlockBests} colors={colors} />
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
    </Pressable>
  );
}
