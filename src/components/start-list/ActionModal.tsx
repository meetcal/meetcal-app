import { IconSymbol } from "@/components/ui/IconSymbol";
import { ListRow, type ListRowProps } from "@/components/ui/ListRow";
import { ModalCard } from "@/components/ui/ModalCard";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import { CALENDAR_EXPORT_IS_PREMIUM } from "@/lib/premium-access";
import { ActionModalProps } from "@/types/start-list";
import { lightImpact as selectionHaptic } from "@/lib/haptics";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

type SaveOption = Pick<ListRowProps, "icon" | "label" | "detail" | "locked"> & { act: () => void };

const ActionModal: React.FC<ActionModalProps> = ({
  visible,
  onClose,
  athleteCount,
  isSubscribed,
  onSaveAll,
  onSaveToCalendar,
  onCreateShareableSchedule,
  onDownloadShareableSchedule,
}) => {
  const colors = useAppColors();
  const options: SaveOption[] = [
    {
      icon: "bookmark",
      label: "Add to Saved",
      detail: "Save sessions to your list",
      act: onSaveAll,
    },
    {
      icon: "calendar",
      label: "Add to Calendar",
      detail: "Save sessions to your calendar",
      locked: CALENDAR_EXPORT_IS_PREMIUM && !isSubscribed,
      act: onSaveToCalendar,
    },
    {
      icon: "photo",
      label: "Create Shareable Schedule",
      detail: "Generate an image to share",
      locked: !isSubscribed,
      act: onCreateShareableSchedule,
    },
    {
      icon: "square.and.arrow.down",
      label: "Download Shareable Schedule",
      detail: "Export the schedule as a CSV file",
      locked: !isSubscribed,
      act: onDownloadShareableSchedule,
    },
  ];

  return (
    <ModalCard
      testID="save-athletes-modal"
      visible={visible}
      onClose={onClose}
      isTranslucent
      header={
        <View
          style={[
            styles.saveModalHeader,
            { borderBottomColor: colors.border },
          ]}
        >
          <ThemedText style={[styles.saveModalTitle, { color: colors.text }]}>
            Save{" "}
            {athleteCount}
            {" "}
            Athletes
          </ThemedText>
          <Pressable
            style={({ pressed }) => [
              styles.closeButton,
              pressed && { opacity: 0.8 },
            ]}
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <IconSymbol
              name="xmark"
              size={20}
              color={colors.secondaryText}
            />
          </Pressable>
        </View>
      }
    >
      {options.map(({ act, ...row }, index) => (
        <ListRow
          key={row.label}
          {...row}
          isLast={index === options.length - 1}
          onPress={() => {
            selectionHaptic();
            onClose();
            act();
          }}
        />
      ))}
    </ModalCard>
  );
};

export default ActionModal;

const styles = StyleSheet.create({
  saveModalHeader: {
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    position: "relative",
  },
  closeButton: {
    position: "absolute",
    right: 16,
    top: 16,
    padding: 4,
    zIndex: 1,
  },
  saveModalTitle: {
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
});
