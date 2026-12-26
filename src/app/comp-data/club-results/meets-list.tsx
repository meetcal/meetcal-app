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
import { formatClubMeetDate, type ClubMeet } from "@/lib/club-meets";
import { clubMeetsResource } from "@/lib/database/fetch-club-stats";
import { posthog } from "@/lib/posthog";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { MEETS_LOADING_LABEL } from "@/lib/meets-list-state";
import { Palette } from "@/constants/Palette";

export default function ClubMeetsListScreen() {
  return (
    <SubscriptionGate>
      <ClubMeetsListScreenContent />
    </SubscriptionGate>
  );
}

function ClubMeetsListScreenContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { club } = useLocalSearchParams<{ club: string }>();

  const [searchQuery, setSearchQuery] = useState("");
  const { isOffline } = useIsOffline();
  const params = useMemo<[string] | null>(() => (club ? [club] : null), [club]);
  const {
    data: allMeets,
    isInitialLoading: isLoading,
    error,
    refresh,
  } = useMutableResource({
    resource: clubMeetsResource,
    screen: "club-results/meets-list",
    params,
    initialData: [] as ClubMeet[],
  });

  useEffect(() => {
    posthog.capture("screen_viewed", {
      screen_name: "Club Meets List",
      club_name: club,
    });
  }, [club]);

  const loadMeets = useCallback(async () => {
    await refresh();
  }, [refresh]);

  const meetQuery = searchQuery.trim();
  const uniqueMeets = meetQuery
    ? allMeets.filter(({ meet }) =>
        meet.toLowerCase().includes(meetQuery.toLowerCase()),
      )
    : allMeets;

  const handleMeetPress = useCallback(
    (meet: string) => {
      posthog.capture("club_meet_selected", {
        club_name: club,
        meet_name: meet,
      });

      router.push({
        pathname: "/comp-data/club-results/results",
        params: { club, meet },
      });
    },
    [router, club],
  );

  const renderEmptyState = () => {
    if (isLoading) return <CenteredLoading label={MEETS_LOADING_LABEL} />;
    if (allMeets.length > 0) {
      return <EmptyState title={`No Meets Match "${meetQuery}"`} message="Try a different search." />;
    }
    if (error || isOffline) {
      return (
        <LoadFailureState
          subject="Meet List"
          isOffline={isOffline}
          error={error}
          onRetry={loadMeets}
        />
      );
    }
    return <EmptyState title={`No Meets Found for ${club}`} />;
  };

  const renderMeetItem = ({ item }: { item: ClubMeet }) => {
    const date = formatClubMeetDate(item.date);
    return (
    <Pressable
      style={({ pressed }) => [
        styles.meetItem,
        {
          backgroundColor: colors.card,
          borderBottomColor: colors.border,
        },
        pressed && { backgroundColor: colors.pressed },
      ]}
      onPress={() => handleMeetPress(item.meet)}
      accessibilityRole="button"
      accessibilityLabel={date ? `${item.meet}, ${date}` : item.meet}
      accessibilityHint="Shows the club's recap for this meet"
    >
      <View style={styles.meetText}>
        <ThemedText style={[styles.meetName, { color: colors.text }]}>
          {item.meet}
        </ThemedText>
        {date ? (
          <ThemedText style={[styles.meetDate, { color: colors.secondaryText }]}>
            {date}
          </ThemedText>
        ) : null}
      </View>
      <IconSymbol
        name="chevron.right"
        size={20}
        color={colors.link}
      />
    </Pressable>
    );
  };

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
        search={searchQuery}
        onChangeSearch={setSearchQuery}
        placeholder="Search meets..."
      />

      {uniqueMeets.length > 0 ? (
        <FlatList
          data={uniqueMeets}
          renderItem={renderMeetItem}
          keyExtractor={(item) => item.meet}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            styles.listContent,
            {
              paddingTop: 16,
              paddingBottom: 80 + insets.bottom,
            },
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
  meetItem: {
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
  meetText: {
    flex: 1,
  },
  meetName: {
    fontSize: 17,
  },
  meetDate: {
    fontSize: 13,
    marginTop: 2,
  },
});
