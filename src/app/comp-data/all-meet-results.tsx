import { athleteResultsHref } from "@/lib/athlete-results-route";
import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { SearchField } from "@/components/ui/SearchField";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import { NAME_SEARCH_MIN_LENGTH, useNameSearch } from "@/hooks/useNameSearch";
import { posthog } from "@/lib/posthog";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

function captureSearch(query: string, names: string[]): void {
  posthog.capture("athlete_history_searched", { query, results_count: names.length });
}

export default function AllMeetResultsScreen() {
  return (
    <SubscriptionGate>
      <AllMeetResultsScreenContent />
    </SubscriptionGate>
  );
}

function AllMeetResultsScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [searchText, setSearchText] = useState("");
  const { status, names, onQueryChange } = useNameSearch({ onAnswer: captureSearch });

  useEffect(() => {
    posthog.capture("screen_viewed", {
      screen_name: "All Meet Results",
    });
  }, []);

  const handleSearchTextChange = useCallback(
    (text: string) => {
      setSearchText(text);
      onQueryChange(text);
    },
    [onQueryChange],
  );

  const handleAthletePress = useCallback(
    (athleteName: string) => {
      posthog.capture("athlete_history_viewed", {
        athlete_name: athleteName,
      });

      router.push(athleteResultsHref({ name: athleteName }));
    },
    [router],
  );

  const renderEmptyState = () => {
    if (status === "loading") {
      return (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={colors.link} />
          <ThemedText
            style={[
              styles.emptyText,
              { color: colors.secondaryText, marginTop: 16 },
            ]}
          >
            Searching...
          </ThemedText>
        </View>
      );
    }

    if (status === "failed") {
      return (
        <View style={styles.centerContainer}>
          <ThemedText style={[styles.emptyTitle, { color: colors.text }]}>
            Error Loading Athletes
          </ThemedText>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            Try searching again
          </ThemedText>
        </View>
      );
    }

    if (status === "offline") {
      return (
        <View style={styles.centerContainer}>
          <ThemedText style={[styles.emptyTitle, { color: colors.text }]}>
            Offline
          </ThemedText>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            Meet results search is not available without an internet connection
          </ThemedText>
        </View>
      );
    }

    if (status === "idle") {
      return (
        <View style={styles.centerContainer}>
          <IconSymbol
            name="magnifyingglass"
            size={48}
            color={colors.secondaryText}
          />
          <ThemedText
            style={[styles.emptyTitle, { color: colors.text, marginTop: 16 }]}
          >
            Search for an Athlete
          </ThemedText>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            Enter a name to view their meet history
          </ThemedText>
        </View>
      );
    }

    if (status === "too-short") {
      return (
        <View style={styles.centerContainer}>
          <IconSymbol
            name="magnifyingglass"
            size={48}
            color={colors.secondaryText}
          />
          <ThemedText
            style={[
              styles.emptyText,
              { color: colors.secondaryText, marginTop: 16 },
            ]}
          >
            Type at least {NAME_SEARCH_MIN_LENGTH} characters to search
          </ThemedText>
        </View>
      );
    }

    return (
      <View style={styles.centerContainer}>
        <ThemedText
          style={[styles.emptyText, { color: colors.secondaryText }]}
        >
          No athletes found
        </ThemedText>
      </View>
    );
  };

  const renderAthleteItem = ({ item }: { item: string }) => (
    <Pressable
      style={({ pressed }) => [
        styles.athleteItem,
        {
          backgroundColor: colors.card,
          borderBottomColor: colors.border,
          marginHorizontal: 16,
          borderRadius: 12,
          marginBottom: 12,
        },
        pressed && { backgroundColor: colors.pressed },
      ]}
      onPress={() => handleAthletePress(item)}
    >
      <ThemedText style={[styles.athleteName, { color: colors.text }]}>
        {item}
      </ThemedText>
      <IconSymbol
        name="chevron.right"
        size={20}
        color={colors.link}
      />
    </Pressable>
  );

  return (
    <ThemedView
      style={[styles.container, { backgroundColor: colors.background }, screenInsets]}
    >
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: "Meet Results",
        }}
      />

      <View
        style={[
          styles.searchContainer,
          {
            backgroundColor: colors.background,
            paddingTop: 12,
          },
        ]}
      >
        <SearchField
          value={searchText}
          onChangeText={handleSearchTextChange}
          placeholder="Search for an athlete"
          autoCapitalize="words"
          returnKeyType="search"
        />
      </View>

      {status === "results" && names.length > 0 ? (
        <FlatList
          data={names}
          renderItem={renderAthleteItem}
          keyExtractor={(item) => item}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{
            paddingBottom: Math.max(80, insets.bottom + 60),
          }}
        />
      ) : (
        renderEmptyState()
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  searchContainer: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: "600",
    marginBottom: 8,
  },
  emptyText: {
    fontSize: 14,
    textAlign: "center",
  },
  athleteItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  athleteName: {
    fontSize: 17,
    flex: 1,
  },
});
