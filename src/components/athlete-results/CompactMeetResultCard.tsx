import { AttemptDisplay, PRBadge, type MeetResultCardProps } from "@/components/athlete-results/MeetResultCard";
import { ThemedText } from "@/components/ui/ThemedText";
import type { AppColors } from "@/hooks/useAppColors";
import { formatResultDate } from "@/lib/athlete-result-display";
import { attemptsOf } from "@/lib/athletes";
import React from "react";
import { StyleSheet, View } from "react-native";

function CompactLiftRow({
  label,
  attempts,
  best,
  isPR,
  colors,
}: {
  label: string;
  attempts: readonly (number | null)[];
  best: number | null;
  isPR: boolean;
  colors: AppColors;
}) {
  return (
    <View style={styles.liftRow}>
      <ThemedText style={[styles.liftLabel, { color: colors.secondaryText }]}>{label}</ThemedText>
      <View style={styles.attempts}>
        {attempts.map((attempt, index) => (
          <AttemptDisplay key={index} attempt={attempt} colors={colors} />
        ))}
      </View>
      <ThemedText style={[styles.best, isPR && { color: colors.prText }]}>{best ?? "—"}</ThemedText>
    </View>
  );
}

export const CompactMeetResultCard = React.memo(function CompactMeetResultCard({
  result,
  colors,
  isSnatchPR,
  isCJPR,
  isTotalPR,
  isFirst,
}: MeetResultCardProps) {
  return (
    <View style={[styles.card, { backgroundColor: colors.card }, isFirst && styles.firstCard]}>
      <View style={styles.titleRow}>
        <ThemedText style={styles.meet}>{result.meet}</ThemedText>
        {isSnatchPR || isCJPR || isTotalPR ? <PRBadge colors={colors} /> : null}
      </View>
      <ThemedText style={[styles.detail, { color: colors.secondaryText }]}>
        {[formatResultDate(result.date), result.age].filter(Boolean).join(" • ")}
      </ThemedText>
      <CompactLiftRow
        label="Snatch"
        attempts={attemptsOf(result, 'snatch')}
        best={result.snatch_best}
        isPR={isSnatchPR}
        colors={colors}
      />
      <CompactLiftRow
        label="CJ"
        attempts={attemptsOf(result, 'cj')}
        best={result.cj_best}
        isPR={isCJPR}
        colors={colors}
      />
      <CompactLiftRow
        label="Total"
        attempts={[]}
        best={result.total}
        isPR={isTotalPR}
        colors={colors}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  firstCard: {
    marginTop: 4,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  meet: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    flexShrink: 1,
  },
  detail: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 4,
  },
  liftRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 24,
  },
  liftLabel: {
    fontSize: 15,
    width: 56,
  },
  attempts: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "space-evenly",
  },
  best: {
    fontSize: 16,
    fontWeight: "600",
    minWidth: 44,
    textAlign: "right",
  },
});
