import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { Palette, WhiteAlpha, WrappedPalette } from "@/constants/Palette";
import type { WrappedSearch } from "@/hooks/useWrappedSearch";
import { DROPDOWN_GAP, dropdownFit } from "@/lib/dropdown-fit";

type WrappedNameFieldProps = {
  search: WrappedSearch;
  scrollPageBy: (distance: number) => void;
};

export function WrappedNameField({ search, scrollPageBy }: WrappedNameFieldProps) {
  const {
    searchQuery,
    onSearchTextChange,
    suggestions,
    loadingSuggestions,
    didYouMean,
    selectSuggestion,
    searchAthlete,
  } = search;
  const fieldRef = useRef<React.ComponentRef<typeof View>>(null);
  const isOpen = suggestions.length > 0;
  const maxHeight = useDropdownHeight({ fieldRef, isOpen, scrollPageBy });

  return (
    <View style={styles.container}>
      <View ref={fieldRef} collapsable={false} style={styles.field}>
        <IconSymbol name="magnifyingglass" size={18} color={WhiteAlpha[50]} />
        <TextInput
          style={styles.input}
          placeholder="Start typing a name..."
          placeholderTextColor={WhiteAlpha[65]}
          value={searchQuery}
          onChangeText={onSearchTextChange}
          autoCapitalize="words"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="search"
          onSubmitEditing={searchAthlete}
        />
        {loadingSuggestions && (
          <ActivityIndicator size="small" color={WhiteAlpha[50]} style={styles.spinner} />
        )}
      </View>
      {isOpen && (
        <View testID="wrapped-name-list" style={[styles.list, { maxHeight }]}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            indicatorStyle="white"
            bounces={false}
          >
            {didYouMean && (
              <Text style={[wrappedStyles.inputLabel, styles.didYouMeanLabel]}>DID YOU MEAN…</Text>
            )}
            {suggestions.map((name) => (
              <Pressable
                key={name}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                onPress={() => selectSuggestion(name)}
                accessibilityRole="button"
                accessibilityLabel={name}
              >
                <IconSymbol name="magnifyingglass" size={14} color={WhiteAlpha[35]} />
                <Text style={styles.rowText} numberOfLines={didYouMean ? undefined : 1}>{name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

function useDropdownHeight({
  fieldRef,
  isOpen,
  scrollPageBy,
}: {
  fieldRef: React.RefObject<React.ComponentRef<typeof View> | null>;
  isOpen: boolean;
  scrollPageBy: (distance: number) => void;
}): number | undefined {
  const { height: windowHeight } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const [height, setHeight] = useState<number>();

  useEffect(() => {
    if (!isOpen) return;
    const fit = () => {
      fieldRef.current?.measureInWindow((_x, y, _width, fieldHeight) => {
        const { maxHeight, scrollBy } = dropdownFit({
          fieldBottom: y + fieldHeight,
          visibleBottom: Keyboard.metrics()?.screenY ?? windowHeight - bottom,
        });
        setHeight(maxHeight);
        if (scrollBy > 0) scrollPageBy(scrollBy);
      });
    };
    fit();
    const subscriptions = [
      Keyboard.addListener("keyboardDidShow", fit),
      Keyboard.addListener("keyboardDidHide", fit),
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, [bottom, fieldRef, isOpen, scrollPageBy, windowHeight]);

  return height;
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 24,
    zIndex: 1,
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: WhiteAlpha[8],
    borderRadius: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: WhiteAlpha[10],
  },
  input: {
    flex: 1,
    paddingVertical: 14,
    paddingHorizontal: 10,
    fontSize: 16,
    color: Palette.white,
    fontWeight: "500",
  },
  spinner: {
    marginRight: 4,
  },
  list: {
    position: "absolute",
    top: "100%",
    left: 0,
    right: 0,
    marginTop: DROPDOWN_GAP,
    backgroundColor: WrappedPalette.midnight,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: WhiteAlpha[10],
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 13,
    paddingHorizontal: 14,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: WhiteAlpha[6],
  },
  rowPressed: {
    backgroundColor: WhiteAlpha[8],
  },
  didYouMeanLabel: {
    paddingHorizontal: 14,
    paddingTop: 12,
    marginBottom: 4,
  },
  rowText: {
    fontSize: 15,
    fontWeight: "500",
    color: WhiteAlpha[85],
    flex: 1,
  },
});
