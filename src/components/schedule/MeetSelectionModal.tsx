import { IconSymbol } from "@/components/ui/IconSymbol";
import { ModalCard } from "@/components/ui/ModalCard";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { UPCOMING_MEETS_MONTHS_RANGE } from "@/hooks/useUpcomingMeets";
import { MeetSelectionModalProps } from "@/types/schedule";
import { bugsReported } from "@/lib/effects";
import { lightImpact } from "@/lib/haptics";
import { noMeetsMessage } from "@/lib/meets-list-state";
import * as Effect from "effect/Effect";
import { useState } from "react";
import {
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";

export function MeetSelectionModal({
  visible,
  onClose,
  meets,
  selectedMeet,
  onSelectMeet,
  onRefresh,
  isRefreshing,
  meetsState,
}: MeetSelectionModalProps) {
  const colors = useAppColors();
  const [isSelecting, setIsSelecting] = useState(false);

  const handleSelectMeet = (meetName: string) => {
    if (isSelecting) return;
    lightImpact();
    setIsSelecting(true);
    Effect.runFork(
      onSelectMeet(meetName).pipe(
        bugsReported("Failed to select meet:"),
        Effect.ensuring(Effect.sync(() => setIsSelecting(false))),
      ),
    );
  };

  return (
    <ModalCard
      testID="meet-selection-modal"
      visible={visible}
      onClose={onClose}
      isTranslucent
      header={
        <View
          style={[styles.modalHeader, { borderBottomColor: colors.border }]}
        >
          <ThemedText style={[styles.modalTitle, { color: colors.text }]}>
            Select Your Meet
          </ThemedText>
          <Pressable
            testID="meet-selection-close"
            accessibilityRole="button"
            accessibilityLabel="Close meet selector"
            style={({ pressed }) => [
              styles.closeButton,
              pressed && { opacity: 0.8 },
            ]}
            onPress={onClose}
          >
            <IconSymbol
              name="xmark"
              size={20}
              color={colors.secondaryText}
            />
          </Pressable>
        </View>
      }
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={onRefresh}
          tintColor={colors.text}
        />
      }
    >
      {meets.map((meet) => (
        <Pressable
          key={meet.id}
          testID={`meet-option-${meet.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`}
          accessibilityRole="button"
          accessibilityLabel={`Select ${meet.name}`}
          accessibilityState={{
            selected: selectedMeet === meet.name,
            disabled: isSelecting,
          }}
          style={({ pressed }) => [
            styles.modalOption,
            { borderBottomColor: colors.border },
            selectedMeet === meet.name && {
              backgroundColor: colors.pressedTranslucent,
            },
            pressed && { opacity: 0.8 },
          ]}
          disabled={isSelecting}
          onPress={() => handleSelectMeet(meet.name)}
        >
          <ThemedText
            style={[
              styles.modalOptionText,
              { color: colors.text },
              selectedMeet === meet.name && { color: colors.link },
            ]}
          >
            {meet.name}
          </ThemedText>
          {selectedMeet === meet.name && (
            <IconSymbol name="checkmark" size={16} color={colors.link} />
          )}
        </Pressable>
      ))}

      {meets.length === 0 && (
        <View style={styles.emptyContainer}>
          <ThemedText style={[styles.emptyText, { color: colors.secondaryText }]}>
            {noMeetsMessage(meetsState, `No meets within ${UPCOMING_MEETS_MONTHS_RANGE} months of today`)}
          </ThemedText>
        </View>
      )}
    </ModalCard>
  );
}

const styles = StyleSheet.create({
  modalHeader: {
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    position: "relative",
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
  closeButton: {
    position: "absolute",
    right: 16,
    top: 16,
    padding: 4,
    zIndex: 1,
  },
  modalOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalOptionText: {
    fontSize: 17,
    width: "90%",
  },
  emptyContainer: {
    padding: 16,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 16,
    textAlign: "center",
  },
});
