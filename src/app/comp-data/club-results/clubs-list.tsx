import { ClubScreenHeader } from "@/components/club-results/ClubScreenHeader";
import { CenteredLoading } from "@/components/ui/CenteredLoading";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { useIsOffline } from "@/hooks/useIsOffline";
import { LoadFailureState } from "@/components/ui/LoadFailureState";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { useAppColors } from "@/hooks/useAppColors";
import { useMutableResource } from "@/hooks/useMutableResource";
import { clubsResource } from "@/lib/database/fetch-club-stats";
import { nameMatchesSearchWords, searchWords } from "@/lib/name-search";
import { posthog } from "@/lib/posthog";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { Palette } from "@/constants/Palette";

export default function ShareResultsByClubScreen() {
  return (
    <SubscriptionGate>
      <ShareResultsByClubScreenContent />
    </SubscriptionGate>
  );
}

function ShareResultsByClubScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [searchText, setSearchText] = useState("");
  const { isOffline } = useIsOffline();
  const {
    data: allClubs,
    isInitialLoading: isLoading,
    error,
    refresh,
  } = useMutableResource({
    resource: clubsResource,
    screen: "club-results/clubs-list",
    params: [] as const,
    initialData: [] as string[],
  });

  useEffect(() => {
    posthog.capture("screen_viewed", {
      screen_name: "Share Results By Club",
    });
  }, []);

  const loadClubs = useCallback(async () => {
    await refresh();
  }, [refresh]);

  const clubQuery = searchText.trim();
  const queryWords = searchWords(clubQuery);
  const filteredClubs =
    queryWords.length === 0
      ? allClubs
      : allClubs.filter((club) => nameMatchesSearchWords(club, queryWords));

  const handleClubPress = useCallback(
    (club: string) => {
      posthog.capture("club_selected_for_results", {
        club_name: club,
      });

      router.push({
        pathname: "/comp-data/club-results/meets-list",
        params: { club },
      });
    },
    [router],
  );

  const renderEmptyState = () => {
    if (isLoading) return <CenteredLoading label="Loading clubs..." />;
    if (allClubs.length > 0) return <EmptyState title={`No Clubs Match "${clubQuery}"`} />;
    if (error || isOffline) {
      return (
        <LoadFailureState
          subject="Club List"
          isOffline={isOffline}
          error={error}
          onRetry={loadClubs}
        />
      );
    }
    return <EmptyState title="No Clubs Available" />;
  };

  const renderClubItem = ({ item }: { item: string }) => (
    <Pressable
      style={({ pressed }) => [
        styles.clubItem,
        {
          backgroundColor: colors.card,
          borderBottomColor: colors.border,
        },
        pressed && { backgroundColor: colors.pressed },
      ]}
      onPress={() => handleClubPress(item)}
      accessibilityRole="button"
      accessibilityLabel={item}
      accessibilityHint="Shows the club's meets"
    >
      <ThemedText style={[styles.clubName, { color: colors.text }]}>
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
          headerShown: false,
        }}
      />

      <ClubScreenHeader
        search={searchText}
        onChangeSearch={setSearchText}
        placeholder="Search clubs..."
      />

      {filteredClubs.length > 0 ? (
        <FlatList
          data={filteredClubs}
          renderItem={renderClubItem}
          keyExtractor={(item) => item}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: 80 + insets.bottom },
          ]}
          showsVerticalScrollIndicator={false}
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
  listContent: {
    padding: 16,
    gap: 12,
  },
  clubItem: {
    borderRadius: 12,
    overflow: "hidden",
    shadowColor: Palette.shadow,
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 16,
  },
  clubName: {
    fontSize: 17,
    flex: 1,
  },
});
