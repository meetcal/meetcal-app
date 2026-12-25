import { IconSymbol } from "@/components/ui/IconSymbol";
import type { AppIconName } from "@/components/ui/ionicon-for-sf-symbol";
import { ThemedText } from "@/components/ui/ThemedText";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";

const LOCKED_DETAIL = "Premium feature. Upgrade to access.";

export type ListRowProps = {
  label: string;
  detail?: string;
  value?: string;
  icon?: AppIconName;
  locked?: boolean;
  busy?: boolean;
  disabled?: boolean;
  isLast?: boolean;
  onPress: () => void;
  testID?: string;
};

export function ListRow({
  label,
  detail,
  value,
  icon,
  locked = false,
  busy = false,
  disabled = false,
  isLast = false,
  onPress,
  testID,
}: ListRowProps) {
  const colors = useAppColors();
  const isDisabled = disabled || busy;
  const shownDetail = locked ? LOCKED_DETAIL : detail;
  const labelColor = locked ? colors.secondaryText : colors.text;

  return (
    <Pressable
      testID={testID}
      style={({ pressed }) => [
        styles.row,
        !isLast && { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth },
        busy && styles.busy,
        pressed && { backgroundColor: colors.pressedTranslucent },
      ]}
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy }}
    >
      {icon && <IconSymbol name={icon} size={22} color={labelColor} />}
      <View style={styles.text}>
        <View style={styles.labelLine}>
          <ThemedText style={[styles.label, { color: labelColor }]}>{label}</ThemedText>
          {locked && <IconSymbol name="lock.fill" size={14} color={colors.secondaryText} />}
        </View>
        {shownDetail ? (
          <ThemedText
            numberOfLines={1}
            ellipsizeMode="tail"
            style={[styles.detail, { color: colors.secondaryText }]}
          >
            {shownDetail}
          </ThemedText>
        ) : null}
      </View>
      {value ? (
        <ThemedText
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[styles.value, { color: colors.secondaryText }]}
        >
          {value}
        </ThemedText>
      ) : null}
      {busy ? (
        <ActivityIndicator size="small" color={colors.link} />
      ) : (
        <IconSymbol name="chevron.right" size={20} color={colors.link} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  busy: {
    opacity: 0.65,
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  labelLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  label: {
    flexShrink: 1,
    fontSize: 17,
  },
  detail: {
    fontSize: 14,
  },
  value: {
    flexShrink: 1,
    maxWidth: "50%",
    fontSize: 14,
    textAlign: "right",
  },
});
