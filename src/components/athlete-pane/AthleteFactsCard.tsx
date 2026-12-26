import { PremiumUnlockBadge } from "@/components/ui/PremiumUnlockBadge";
import { SubscriptionUnknownNotice } from "@/components/ui/SubscriptionUnknownNotice";
import { ThemedText } from "@/components/ui/ThemedText";
import type { AppColors } from "@/hooks/useAppColors";
import { LAST_YEAR_BESTS_FAILED_TEXT } from "@/hooks/useLastYearBests";
import type { LastYearBests } from "@/lib/last-year-bests";
import type { PremiumAccess } from "@/lib/premium-access";
import { formatReferenceKg } from "@/lib/reference-values";
import { athleteEntryFacts } from "@/lib/start-list-utils";
import type { SessionAthlete } from "@/types/schedule-details";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

export interface PaneSession {
  label: string;
  dateLabel: string | null;
  onPress: () => void;
}

function Fact({ label, value, colors }: { label: string; value: string; colors: AppColors }) {
  return (
    <View style={styles.fact}>
      <ThemedText style={[styles.label, { color: colors.secondaryText }]}>{label}</ThemedText>
      <ThemedText style={styles.value}>{value}</ThemedText>
    </View>
  );
}

function SessionFact({ session, colors }: { session: PaneSession; colors: AppColors }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.fact, pressed && styles.pressed]}
      onPress={session.onPress}
      accessibilityRole="button"
    >
      <ThemedText style={[styles.label, { color: colors.secondaryText }]}>Session</ThemedText>
      <ThemedText style={[styles.value, { color: colors.link }]}>{session.label}</ThemedText>
      {session.dateLabel ? (
        <ThemedText style={[styles.label, { color: colors.secondaryText }]}>
          {session.dateLabel}
        </ThemedText>
      ) : null}
    </Pressable>
  );
}

function PremiumBests({
  access,
  bests,
  onUnlock,
  colors,
}: {
  access: PremiumAccess;
  bests: LastYearBests;
  onUnlock: () => void;
  colors: AppColors;
}) {
  if (access === "unknown") return <SubscriptionUnknownNotice />;
  if (access === "denied") {
    return (
      <Pressable
        testID="athlete-pane-unlock"
        style={({ pressed }) => pressed && styles.pressed}
        onPress={onUnlock}
        accessibilityRole="button"
      >
        <ThemedText style={[styles.unlockLabel, { color: colors.secondaryText }]}>
          Bests and Meet Results
        </ThemedText>
        <PremiumUnlockBadge />
      </Pressable>
    );
  }
  if (access === "checking" || bests === null) {
    return <ActivityIndicator size="small" color={colors.secondaryText} />;
  }
  return (
    <>
      <ThemedText style={[styles.bestsTitle, { color: colors.secondaryText }]}>
        Bests From The Last Year
      </ThemedText>
      {bests === "failed" ? (
        <ThemedText style={[styles.label, { color: colors.secondaryText }]}>
          {LAST_YEAR_BESTS_FAILED_TEXT}
        </ThemedText>
      ) : (
        <View style={styles.row}>
          <Fact label="Snatch" value={formatReferenceKg(bests.snatch_best)} colors={colors} />
          <Fact label="CJ" value={formatReferenceKg(bests.cj_best)} colors={colors} />
          <Fact label="Total" value={formatReferenceKg(bests.total)} colors={colors} />
        </View>
      )}
    </>
  );
}

export function AthleteFactsCard({
  athlete,
  session,
  access,
  bests,
  onUnlock,
  colors,
}: {
  athlete: SessionAthlete;
  session: PaneSession | null;
  access: PremiumAccess;
  bests: LastYearBests | "choose";
  onUnlock: () => void;
  colors: AppColors;
}) {
  const facts = athleteEntryFacts(athlete);
  return (
    <View style={[styles.card, { backgroundColor: colors.card }]}>
      <View style={styles.facts}>
        <View style={styles.row}>
          <Fact label="Club" value={facts.club} colors={colors} />
          {session ? <SessionFact session={session} colors={colors} /> : null}
        </View>
        <View style={styles.row}>
          <Fact label="Weight Class" value={facts.weightClass} colors={colors} />
          <Fact label="Age" value={facts.age} colors={colors} />
          <Fact label="Entry Total" value={facts.entryTotal} colors={colors} />
        </View>
      </View>
      {bests !== "choose" && (
        <View style={[styles.bests, { borderTopColor: colors.border }]}>
          <PremiumBests
            access={access}
            bests={bests}
            onUnlock={onUnlock}
            colors={colors}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    padding: 16,
  },
  facts: {
    gap: 12,
  },
  row: {
    flexDirection: "row",
    gap: 16,
  },
  fact: {
    flex: 1,
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
  },
  value: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "500",
  },
  pressed: {
    opacity: 0.8,
  },
  bests: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bestsTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    marginBottom: 8,
  },
  unlockLabel: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
});
