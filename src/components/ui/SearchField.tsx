import { IconSymbol } from "@/components/ui/IconSymbol";
import { Palette } from "@/constants/Palette";
import { useAppColors } from "@/hooks/useAppColors";
import React from "react";
import { Pressable, StyleSheet, TextInput, View, type TextInputProps } from "react-native";

type SearchFieldProps = Pick<TextInputProps, "testID" | "autoCapitalize" | "returnKeyType"> & {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  backgroundColor?: string;
};

export function SearchField({
  value,
  onChangeText,
  placeholder,
  backgroundColor,
  ...inputProps
}: SearchFieldProps) {
  const colors = useAppColors();
  return (
    <View
      style={[
        styles.field,
        { backgroundColor: backgroundColor ?? colors.card, borderColor: colors.border },
      ]}
    >
      <IconSymbol name="magnifyingglass" size={16} color={colors.secondaryText} />
      <TextInput
        {...inputProps}
        style={[styles.input, { color: colors.text }]}
        placeholder={placeholder}
        placeholderTextColor={colors.secondaryText}
        value={value}
        onChangeText={onChangeText}
        autoCorrect={false}
        spellCheck={false}
      />
      {value.length > 0 && (
        <Pressable
          onPress={() => onChangeText("")}
          style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
        >
          <IconSymbol name="xmark.circle.fill" size={16} color={colors.secondaryText} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 8,
    shadowColor: Palette.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 1,
    elevation: 1,
  },
  input: {
    flex: 1,
    fontSize: 16,
    padding: 0,
    height: 24,
    marginRight: 8,
  },
  clearButton: {
    padding: 4,
    marginRight: -4,
  },
  pressed: {
    opacity: 0.7,
  },
});
