import { IconSymbol } from "@/components/ui/IconSymbol";
import { ModalCard } from "@/components/ui/ModalCard";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { CalendarDestination } from "@/utils/calendar";
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
} from "react-native";

interface CalendarDestinationPickerModalProps {
  visible: boolean;
  title: string;
  destinations: CalendarDestination[];
  selectedId?: string | null;
  onClose: () => void;
  onSelect: (destination: CalendarDestination) => void;
  onClear?: () => void;
  isLoading?: boolean;
}

export function CalendarDestinationPickerModal({
  visible,
  title,
  destinations,
  selectedId,
  onClose,
  onSelect,
  onClear,
  isLoading = false,
}: CalendarDestinationPickerModalProps) {
  const colors = useAppColors();

  return (
    <ModalCard
      testID="calendar-picker"
      visible={visible}
      onClose={onClose}
      header={
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <ThemedText style={[styles.title, { color: colors.text }]}>
            {title}
          </ThemedText>
          <Pressable
            style={({ pressed }) => [styles.closeButton, pressed && { opacity: 0.7 }]}
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <IconSymbol name="xmark" size={20} color={colors.secondaryText} />
          </Pressable>
        </View>
      }
      footer={
        onClear && (
          <Pressable
            style={({ pressed }) => [
              styles.clearButton,
              { borderTopColor: colors.border },
              pressed && { backgroundColor: colors.pressed },
            ]}
            onPress={onClear}
          >
            <ThemedText style={[styles.clearText, { color: colors.fail }]}>
              Clear Selection
            </ThemedText>
          </Pressable>
        )
      }
    >
      {isLoading ? (
        <View style={styles.loadingState}>
          <ActivityIndicator color={colors.link} />
        </View>
      ) : destinations.length === 0 ? (
        <View style={styles.emptyState}>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            No writable calendars available on this device.
          </ThemedText>
        </View>
      ) : (
        destinations.map((destination, index) => {
          const isSelected = destination.id === selectedId;

          return (
            <Pressable
              key={destination.id}
              style={({ pressed }) => [
                styles.option,
                { borderBottomColor: colors.border },
                pressed && { backgroundColor: colors.pressed },
              ]}
              onPress={() => onSelect(destination)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
            >
              <View style={styles.optionText}>
                <ThemedText
                  style={[styles.optionTitle, { color: colors.text }]}
                >
                  {destination.title}
                </ThemedText>
                <ThemedText
                  style={[
                    styles.optionSubtitle,
                    { color: colors.secondaryText },
                  ]}
                >
                  {destination.label}
                </ThemedText>
              </View>
              {isSelected && (
                <IconSymbol
                  name="checkmark"
                  size={18}
                  color={colors.link}
                />
              )}
              {!isSelected && index === 0 && (
                <ThemedText
                  style={[
                    styles.recommendedText,
                    { color: colors.secondaryText },
                  ]}
                >
                  Recommended
                </ThemedText>
              )}
            </Pressable>
          );
        })
      )}
    </ModalCard>
  );
}

const OPTION_TEXT_MIN_WIDTH = 160;

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: {
    flexShrink: 1,
    fontSize: 18,
    fontWeight: "600",
  },
  closeButton: {
    padding: 4,
  },
  loadingState: {
    paddingVertical: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyState: {
    padding: 20,
  },
  emptyText: {
    fontSize: 15,
    textAlign: "center",
  },
  option: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 12,
  },
  optionText: {
    flex: 1,
    minWidth: OPTION_TEXT_MIN_WIDTH,
  },
  optionTitle: {
    fontSize: 16,
    fontWeight: "500",
    marginBottom: 3,
  },
  optionSubtitle: {
    fontSize: 13,
  },
  recommendedText: {
    fontSize: 12,
    fontWeight: "500",
  },
  clearButton: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  clearText: {
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
  },
});
