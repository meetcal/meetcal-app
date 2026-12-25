import { IconSymbol } from "@/components/ui/IconSymbol";
import { SearchField } from "@/components/ui/SearchField";
import { useAppColors } from "@/hooks/useAppColors";
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export function ClubScreenHeader({
  search,
  onChangeSearch,
  placeholder,
}: {
  search: string;
  onChangeSearch: (text: string) => void;
  placeholder: string;
}) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  return (
    <View
      style={[
        styles.header,
        {
          backgroundColor: colors.background,
          borderBottomColor: colors.border,
          paddingTop: insets.top + 16,
        },
      ]}
    >
      <Pressable
        onPress={() => router.back()}
        style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Back"
      >
        <IconSymbol name="chevron.left" size={24} color={colors.text} />
      </Pressable>
      <View style={styles.search}>
        <SearchField
          value={search}
          onChangeText={onChangeSearch}
          placeholder={placeholder}
          autoCapitalize="none"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 16,
    borderBottomWidth: 1,
  },
  backButton: {
    paddingVertical: 8,
    paddingRight: 4,
  },
  search: {
    flex: 1,
  },
  pressed: {
    opacity: 0.7,
  },
});
