import { IconSymbol } from "@/components/ui/IconSymbol";
import {
  CURRENT_VERSION,
  getAnnouncementForVersion,
  VERSION_ANNOUNCEMENT_KEY,
} from "@/config/version-announcements";
import { useAppColors } from "@/hooks/useAppColors";
import { useLatestRun } from "@/hooks/useLatestRun";
import { logged, removeStored } from "@/lib/device-storage";
import { isMaestroE2E } from "@/lib/e2e";
import { bugsAsFailures } from "@/lib/effects";
import { announcementMarkedSeen, announcementSeen } from "@/lib/onboarding";
import * as Effect from "effect/Effect";
import React, { useEffect, useState } from "react";
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Palette } from "@/constants/Palette";
import { ModalCard } from "@/components/ui/ModalCard";

let announcementClaimedThisSession = false;

export function VersionAnnouncement() {
  const [isVisible, setIsVisible] = useState(false);
  const colors = useAppColors();
  const { run, stop } = useLatestRun();

  const announcement = getAnnouncementForVersion(CURRENT_VERSION);

  useEffect(() => {
    if (isMaestroE2E() || !announcement) return;

    run(
      announcementSeen(CURRENT_VERSION).pipe(
        Effect.map((isSeen) => {
          if (isSeen || announcementClaimedThisSession) return;
          announcementClaimedThisSession = true;
          setIsVisible(true);
        }),
        Effect.catch(logged("Error checking version announcement:")),
      ),
    );
    return stop;
  }, [announcement, run, stop]);

  const handleDismiss = () => {
    Effect.runFork(
      announcementMarkedSeen(CURRENT_VERSION).pipe(
        bugsAsFailures,
        Effect.catch(logged("Error dismissing version announcement:")),
        Effect.andThen(Effect.sync(() => setIsVisible(false))),
      ),
    );
  };

  if (!announcement || isMaestroE2E()) {
    return null;
  }

  return (
    <ModalCard
      testID="version-announcement"
      visible={isVisible}
      onClose={handleDismiss}
      placement="bottom"
      header={
        <View style={styles.header}>
          <View style={styles.headerContent}>
            <Text style={[styles.title, { color: colors.text }]}>
              {announcement.title}
            </Text>
            <Text style={[styles.version, { color: colors.secondaryText }]}>
              Version{" "}
              {CURRENT_VERSION}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.closeButton}
            onPress={handleDismiss}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <IconSymbol
              name="xmark"
              size={20}
              color={colors.secondaryText}
            />
          </TouchableOpacity>
        </View>
      }
      footer={
        <TouchableOpacity
          style={[styles.dismissButton, { backgroundColor: colors.link }]}
          onPress={handleDismiss}
        >
          <Text style={styles.dismissButtonText}>Got It</Text>
        </TouchableOpacity>
      }
    >
      <View style={styles.content}>
        {announcement.message && (
          <Text style={[styles.message, { color: colors.text }]}>
            {announcement.message}
          </Text>
        )}

        {announcement.features && announcement.features.length > 0 && (
          <View style={styles.featuresContainer}>
            {announcement.features.map((feature) => (
              <View key={feature} style={styles.featureItem}>
                <IconSymbol
                  name="checkmark.circle.fill"
                  size={18}
                  color={colors.link}
                />
                <Text style={[styles.featureText, { color: colors.text }]}>
                  {feature}
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </ModalCard>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 20,
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 20,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 16,
  },
  headerContent: {
    flex: 1,
    marginRight: 12,
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 4,
  },
  version: {
    fontSize: 14,
    fontWeight: "500",
    opacity: 0.7,
  },
  closeButton: {
    padding: 4,
  },
  message: {
    fontSize: 16,
    lineHeight: 24,
    marginBottom: 20,
  },
  featuresContainer: {
    marginTop: 8,
    marginBottom: 8,
  },
  featureItem: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginBottom: 12,
    gap: 12,
  },
  featureText: {
    fontSize: 15,
    lineHeight: 22,
    flex: 1,
  },
  dismissButton: {
    marginTop: 20,
    marginHorizontal: 20,
    paddingVertical: 16,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  dismissButtonText: {
    color: Palette.white,
    fontSize: 17,
    fontWeight: "600",
  },
});

export const versionAnnouncementReset = removeStored(VERSION_ANNOUNCEMENT_KEY).pipe(
  Effect.map(() => {
    announcementClaimedThisSession = false;
  }),
  Effect.catch(logged("Error resetting version announcement:")),
);
