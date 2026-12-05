import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import { Modal, StyleSheet, View } from "react-native";
import type { FilterSheetProps } from "./FilterSheet";

const FilterSheet: React.FC<FilterSheetProps> = ({
  visible,
  onClose,
  header,
  children,
}) => {
  const colors = useAppColors();

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[styles.sheetContent, { backgroundColor: colors.card }]}>
        <View style={styles.handleContainer}>
          <View
            style={[styles.handle, { backgroundColor: colors.borderBottom }]}
          />
        </View>
        {header}
        {children}
      </View>
    </Modal>
  );
};

export default FilterSheet;

const styles = StyleSheet.create({
  sheetContent: {
    flex: 1,
  },
  handleContainer: {
    alignItems: "center",
    paddingTop: 8,
    paddingBottom: 4,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
});
