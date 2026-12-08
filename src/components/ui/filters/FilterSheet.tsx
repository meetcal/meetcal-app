import { useAppColors } from "@/hooks/useAppColors";
import React, { useEffect, useMemo, useRef } from "react";
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isSheetDrag, shouldDismissSheet } from "./filterSheetGesture";
import { BlackAlpha } from "@/constants/Palette";
import { AppModal } from "@/components/ui/AppModal";

export interface FilterSheetProps {
  visible: boolean;
  onClose: () => void;
  header?: React.ReactNode;
  children: React.ReactNode;
}

const FilterSheet: React.FC<FilterSheetProps> = ({
  visible,
  onClose,
  header,
  children,
}) => {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const sheetTopOffset = insets.top + 10;
  const sheetHeight = windowHeight - sheetTopOffset;

  const translateY = useRef(new Animated.Value(0)).current;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);

  const panResponder = useMemo(() => {
    const springBack = () =>
      Animated.spring(translateY, {
        toValue: 0,
        bounciness: 0,
        useNativeDriver: true,
      }).start();

    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => isSheetDrag(g.dx, g.dy),
      onMoveShouldSetPanResponderCapture: (_, g) => isSheetDrag(g.dx, g.dy),
      onPanResponderMove: (_, g) => translateY.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (shouldDismissSheet(g.dy, g.vy, sheetHeight)) {
          onCloseRef.current();
        } else {
          springBack();
        }
      },
      onPanResponderTerminate: springBack,
    });
  }, [sheetHeight, translateY]);

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      {(screenInsets) => (
        <View style={styles.sheetWrapper}>
          <Pressable style={styles.sheetBackdrop} onPress={onClose} />
          <Animated.View
            style={[
              styles.sheetContent,
              {
                backgroundColor: colors.card,
                top: sheetTopOffset,
                left: screenInsets.paddingLeft,
                right: screenInsets.paddingRight,
                height: sheetHeight,
                transform: [{ translateY }],
              },
            ]}
          >
            <View {...panResponder.panHandlers}>
              <View style={styles.handleContainer}>
                <View
                  style={[
                    styles.handle,
                    { backgroundColor: colors.borderBottom },
                  ]}
                />
              </View>
              {header}
            </View>
            {children}
          </Animated.View>
        </View>
      )}
    </AppModal>
  );
};

export default FilterSheet;

const styles = StyleSheet.create({
  sheetWrapper: {
    flex: 1,
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: BlackAlpha[40],
  },
  sheetContent: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: "hidden",
  },
  handleContainer: {
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 10,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
});
