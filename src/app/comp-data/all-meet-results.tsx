import { athleteResultsHref } from "@/lib/athlete-results-route";
import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { getChevronIcon } from "@/lib/start-list-utils";
import { useIsOffline } from "@/hooks/useIsOffline";
import { useRetryOnReconnect } from "@/hooks/useRetryOnReconnect";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import { searchAthletesByName } from "@/lib/database/queries";
import { isNetworkAvailable } from "@/lib/networkUtils";
import { posthog } from "@/lib/posthog";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";

const MIN_SEARCH_QUERY_LENGTH = 3;

const SEARCH_DEBOUNCE_MS = 500;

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
  const [isLoading, setIsLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<string[]>([]);
  const [answeredQuery, setAnsweredQuery] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useIsOffline();
  const searchRequestVersion = useRef(0);

  useEffect(() => {
    posthog.capture("screen_viewed", {
      screen_name: "All Meet Results",
    });
  }, []);

  const performSearch = useEffectEvent(async (query: string) => {
    const requestVersion = ++searchRequestVersion.current;
    setSearchResults([]);
    setIsLoading(true);
    setError(null);
    const hasNetwork = await isNetworkAvailable();
    if (!hasNetwork) {
      if (requestVersion !== searchRequestVersion.current) return;
      setError(null);
      setSearchResults([]);
      setIsOffline(true);
      setIsLoading(false);
      return;
    }

    try {
      const results = await searchAthletesByName(query);
      if (requestVersion !== searchRequestVersion.current) return;
      setSearchResults(results);
      setAnsweredQuery(query);

      posthog.capture("athlete_history_searched", {
        query: query,
        results_count: results.length,
      });
    } catch (err) {
      if (requestVersion !== searchRequestVersion.current) return;
      console.error("Error searching athletes:", err);
      setError("Failed to search athletes");
      setSearchResults([]);
    } finally {
      if (requestVersion !== searchRequestVersion.current) return;
      setIsLoading(false);
    }
  });

  const handleSearchTextChange = useCallback((text: string) => {
    searchRequestVersion.current += 1;
    setSearchText(text);
    setSearchResults([]);
    setAnsweredQuery(null);
    setError(null);
    setIsLoading(text.trim().length >= MIN_SEARCH_QUERY_LENGTH);
  }, []);

  useEffect(() => {
    const query = searchText.trim();
    if (query.length < MIN_SEARCH_QUERY_LENGTH) return;
    const timer = setTimeout(() => {
      void performSearch(query);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [searchText, retryCount]);

  const query = searchText.trim();
  const isUnanswered =
    query.length >= MIN_SEARCH_QUERY_LENGTH && !isLoading && answeredQuery !== query;
  useRetryOnReconnect(isUnanswered, () => {
    setIsLoading(true);
    setRetryCount((count) => count + 1);
  });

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
    if (isLoading) {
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

    if (error) {
      return (
        <View style={styles.centerContainer}>
          <ThemedText style={[styles.emptyTitle, { color: colors.text }]}>
            Error loading athletes
          </ThemedText>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            Try searching again
          </ThemedText>
        </View>
      );
    }

    if (isOffline || isUnanswered) {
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

    if (searchText.trim().length === 0) {
      return (
        <View style={styles.centerContainer}>
          <IconSymbol
            name={Platform.OS === "ios" ? "magnifyingglass" : "search"}
            size={48}
            color={colors.secondaryText}
          />
          <ThemedText
            style={[styles.emptyTitle, { color: colors.text, marginTop: 16 }]}
          >
            Search for an athlete
          </ThemedText>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            Enter a name to view their meet history
          </ThemedText>
        </View>
      );
    }

    if (
      searchText.trim().length > 0 &&
      searchText.trim().length < MIN_SEARCH_QUERY_LENGTH
    ) {
      return (
        <View style={styles.centerContainer}>
          <IconSymbol
            name={Platform.OS === "ios" ? "magnifyingglass" : "search"}
            size={48}
            color={colors.secondaryText}
          />
          <ThemedText
            style={[
              styles.emptyText,
              { color: colors.secondaryText, marginTop: 16 },
            ]}
          >
            Type at least {MIN_SEARCH_QUERY_LENGTH} characters to search
          </ThemedText>
        </View>
      );
    }

    if (searchResults.length === 0) {
      return (
        <View style={styles.centerContainer}>
          <ThemedText
            style={[styles.emptyText, { color: colors.secondaryText }]}
          >
            No athletes found
          </ThemedText>
        </View>
      );
    }

    return null;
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
        name={getChevronIcon("right")}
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
            paddingTop: Platform.OS === "android" ? 12 : 12,
          },
        ]}
      >
        <View
          style={[
            styles.searchInputContainer,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          <IconSymbol
            name={Platform.OS === "ios" ? "magnifyingglass" : "search"}
            size={20}
            color={colors.secondaryText}
          />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Search for an athlete"
            placeholderTextColor={colors.placeholder}
            value={searchText}
            onChangeText={handleSearchTextChange}
            autoCapitalize="words"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="search"
          />
          {searchText.length > 0 && (
            <Pressable
              onPress={() => handleSearchTextChange("")}
              style={styles.clearButton}
            >
              <IconSymbol
                name={
                  Platform.OS === "ios" ? "xmark.circle.fill" : "close-circle"
                }
                size={20}
                color={colors.secondaryText}
              />
            </Pressable>
          )}
        </View>
      </View>

      {searchResults.length > 0 ? (
        <FlatList
          data={searchResults}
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
  searchInputContainer: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 44,
  },
  searchInput: {
    flex: 1,
    fontSize: 17,
    paddingVertical: 0,
  },
  clearButton: {
    padding: 4,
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
