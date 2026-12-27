import * as Effect from "effect/Effect";
import { SLIDE_IN_FROM_RIGHT, stackHeaderOptions } from "@/lib/stack-header-options";
import { IconSymbol } from "@/components/ui/IconSymbol";
import { ListRow } from "@/components/ui/ListRow";
import { LoadFailureState } from "@/components/ui/LoadFailureState";
import { ThemedText } from "@/components/ui/ThemedText";
import { ThemedView } from "@/components/ui/ThemedView";
import { GenericFilterModal } from "@/components/ui/filters";
import { useAppColors } from "@/hooks/useAppColors";
import { useIsOffline } from "@/hooks/useIsOffline";
import { useMutableResource } from "@/hooks/useMutableResource";
import {
  intlRankingsFilterSections,
  qualifyingTotalsFilterSections,
  STANDARDS_FILTER_SECTIONS,
} from "@/lib/comp-data-filters";
import {
  categoriesFromTotals,
  EMPTY_QUALIFYING_TOTALS,
  qualifyingTotalsResource,
} from "@/lib/database/fetch-qualifying-totals";
import { standardsResource } from "@/lib/database/fetch-standards";
import {
  IntlRanking,
  intlRankingsResource,
} from "@/lib/database/fetchIntlRankings";
import { createWriteChain, inTurn } from "@/lib/data/write-chain";
import { logged } from "@/lib/device-storage";
import { bugsAsFailures } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";
import { EMPTY_STANDARDS } from "@/types/standards";
import {
  applyWidgetFilters,
  buildDataWidgetPayloads,
  buildIntlRankingsWidgetPayload,
  buildQualifyingTotalsWidgetPayload,
  buildStandardsWidgetPayload,
  DataWidgetPayloads,
  defaultWidgetSettings,
  canSyncDataWidgets,
  markDataWidgetCommitStarted,
  normalizeWidgetSettings,
  readWidgetFilters,
  storedWidgetSettings,
  syncDataWidgets,
  WidgetKind,
  WidgetSettings,
  widgetSettingsSaved,
} from "@/utils/dataWidgets";
import { Stack } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { showToast } from "@/lib/toast";
import { useScreenHorizontalInsets } from "@/hooks/useScreenInsets";
import { Palette } from "@/constants/Palette";
import { SubscriptionGate } from "@/components/ui/SubscriptionGate";
import { DEEP_LINKS } from "@/utils/deepLinks";

type ActiveModal = WidgetKind | null;

type CommitOptions = {
  interactive?: boolean;
  announceSuccess?: boolean;
  dedupe?: boolean;
};

export default function WidgetSettingsScreen() {
  return (
    <SubscriptionGate from={DEEP_LINKS.widgetSettings} feature="widget-settings">
      <WidgetSettingsContent />
    </SubscriptionGate>
  );
}

const UNSYNCED_WIDGETS_MESSAGE =
  "Widget settings saved. Your widgets will update once the widget data loads.";

function WidgetSettingsContent() {
  const screenInsets = useScreenHorizontalInsets();
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const [settings, setSettings] = useState<WidgetSettings>(defaultWidgetSettings);
  const [settingsLoad, setSettingsLoad] = useState<"loading" | "loaded" | "failed">("loading");
  const settingsLoaded = settingsLoad === "loaded";
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [isSaving, setIsSaving] = useState(false);
  const lastCommittedSignature = useRef<string | null>(null);
  const [commitInOrder] = useState(createWriteChain);
  const pendingInteractiveCommits = useRef(0);

  const {
    data: totalsData,
    isInitialLoading: totalsLoading,
    error: totalsError,
    refresh: refreshTotals,
  } = useMutableResource({
    resource: qualifyingTotalsResource,
    params: [] as const,
    initialData: EMPTY_QUALIFYING_TOTALS,
  });
  const {
    data: standardsData,
    isInitialLoading: standardsLoading,
    error: standardsError,
    refresh: refreshStandards,
  } = useMutableResource({
    resource: standardsResource,
    params: [] as const,
    initialData: EMPTY_STANDARDS,
  });
  const {
    data: intlRankings,
    isInitialLoading: rankingsLoading,
    error: rankingsError,
    refresh: refreshRankings,
  } = useMutableResource({
    resource: intlRankingsResource,
    params: [] as const,
    initialData: [] as IntlRanking[],
  });

  useEffect(() => {
    if (settingsLoad !== "loading") return;
    const load = Effect.runFork(
      storedWidgetSettings.pipe(
        Effect.andThen((stored) =>
          Effect.sync(() => {
            setSettings(stored);
            setSettingsLoad("loaded");
          }),
        ),
        bugsAsFailures,
        Effect.catch((failure) =>
          logged("Failed to load widget settings")(failure).pipe(
            Effect.andThen(Effect.sync(() => setSettingsLoad("failed"))),
          ),
        ),
      ),
    );
    return () => load.interruptUnsafe();
  }, [settingsLoad]);

  useEffect(() => {
    if (!settingsLoaded) return;
    setSettings((previous) =>
      normalizeWidgetSettings(previous, totalsData, intlRankings),
    );
  }, [intlRankings, settingsLoaded, totalsData]);

  const buildPayloads = useCallback(
    (next: WidgetSettings): DataWidgetPayloads =>
      buildDataWidgetPayloads({ totalsData, standardsData, intlRankings }, next),
    [intlRankings, standardsData, totalsData],
  );

  const loading = totalsLoading || standardsLoading || rankingsLoading;
  const error = totalsError || standardsError || rankingsError;
  const { isOffline } = useIsOffline();
  const settingsFailed = settingsLoad === "failed";
  const hasFailed = settingsFailed || error !== null;
  const isLoadingAnything = loading || settingsLoad === "loading";
  const retryFailed = () => {
    if (settingsFailed) setSettingsLoad("loading");
    if (totalsError) void refreshTotals();
    if (standardsError) void refreshStandards();
    if (rankingsError) void refreshRankings();
  };

  const commitWidgets = useCallback(
    (next: WidgetSettings, options: CommitOptions = {}) => {
      const payloads = buildPayloads(next);
      const signature = JSON.stringify({ settings: next, payloads });
      const syncable = canSyncDataWidgets({
        loading,
        error,
        settings: next,
        totalsData,
        standardsData,
        intlRankings,
      });
      if (options.interactive) {
        pendingInteractiveCommits.current += 1;
        setIsSaving(true);
      }

      const reportFailure = options.interactive
        ? failureToasted("Failed to save widget settings", "Failed to save widget settings. Please try again.")
        : logged("Failed to save widget settings");
      const committed = Effect.gen(function* () {
        if (options.dedupe && lastCommittedSignature.current === signature) return;
        markDataWidgetCommitStarted();
        yield* widgetSettingsSaved(next);
        if (!syncable) {
          if (options.interactive) {
            showToast({ type: "info", message: UNSYNCED_WIDGETS_MESSAGE });
          }
          return;
        }
        syncDataWidgets(payloads);
        lastCommittedSignature.current = signature;
        if (options.announceSuccess) {
          showToast({
            type: "success",
            message: "Widget settings saved. Your widgets will update shortly.",
          });
        }
      }).pipe(
        bugsAsFailures,
        Effect.catch((failure) =>
          Effect.sync(() => {
            lastCommittedSignature.current = null;
          }).pipe(Effect.andThen(reportFailure(failure))),
        ),
      );
      Effect.runFork(
        inTurn(commitInOrder, committed).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (!options.interactive) return;
              pendingInteractiveCommits.current -= 1;
              setIsSaving(pendingInteractiveCommits.current > 0);
            }),
          ),
        ),
      );
    },
    [buildPayloads, commitInOrder, error, intlRankings, loading, standardsData, totalsData],
  );

  const handleApply = (kind: WidgetKind, filters: Record<string, string>) => {
    const nextSettings = applyWidgetFilters(settings, kind, filters);
    setSettings(nextSettings);
    setActiveModal(null);
    commitWidgets(nextSettings, { interactive: true });
  };

  const {
    qualifyingTotals,
    standards,
    intlRankings: rankings,
  } = useMemo(() => buildPayloads(settings), [buildPayloads, settings]);

  useEffect(() => {
    if (!settingsLoaded) return;
    if (
      !canSyncDataWidgets({
        loading,
        error,
        settings,
        totalsData,
        standardsData,
        intlRankings,
      })
    ) {
      return;
    }
    commitWidgets(settings, { dedupe: true });
  }, [
    commitWidgets,
    error,
    intlRankings,
    loading,
    settings,
    settingsLoaded,
    standardsData,
    totalsData,
  ]);

  const updateDisabled = isSaving || loading || !!error;

  return (
    <ThemedView style={[styles.container, { backgroundColor: colors.background }, screenInsets]}>
      <Stack.Screen
        options={{
          ...stackHeaderOptions(colors),
          ...SLIDE_IN_FROM_RIGHT,
          title: "Widget Settings",
        }}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(32, insets.bottom + 24) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {isLoadingAnything && (
          <View style={[styles.statusRow, { backgroundColor: colors.card }]}>
            <ActivityIndicator color={colors.link} />
            <ThemedText style={[styles.statusText, { color: colors.secondaryText }]}>
              Loading widget data
            </ThemedText>
          </View>
        )}

        {hasFailed && !isLoadingAnything && (
          <View style={[styles.card, { backgroundColor: colors.card }]}>
            <LoadFailureState
              subject={settingsFailed ? "Widget Settings" : "Widget Data"}
              isOffline={isOffline && !settingsFailed}
              error={settingsFailed ? null : error}
              onRetry={retryFailed}
              style={styles.failure}
            />
          </View>
        )}

        {settingsLoaded && (
          <>
            <View style={[styles.card, { backgroundColor: colors.card }]}>
              <ListRow
                label="Qualifying Totals"
                detail={qualifyingTotals.subtitle}
                onPress={() => setActiveModal("qualifyingTotals")}
              />
              <ListRow
                label="A/B Standards"
                detail={standards.subtitle}
                onPress={() => setActiveModal("standards")}
              />
              <ListRow
                label="International Rankings"
                detail={rankings.subtitle || "Choose rankings filters"}
                isLast
                onPress={() => setActiveModal("intlRankings")}
              />
            </View>

            <Pressable
              disabled={updateDisabled}
              style={({ pressed }) => [
                styles.saveButton,
                { backgroundColor: colors.link },
                updateDisabled && styles.disabled,
                pressed && !updateDisabled && { opacity: 0.85 },
              ]}
              onPress={() =>
                commitWidgets(settings, {
                  interactive: true,
                  announceSuccess: true,
                })
              }
            >
              {isSaving ? (
                <ActivityIndicator color={Palette.white} />
              ) : (
                <View style={styles.saveButtonContent}>
                  <IconSymbol name="arrow.clockwise" size={18} color={Palette.white} />
                  <ThemedText style={styles.saveButtonText}>Update Widgets</ThemedText>
                </View>
              )}
            </Pressable>
          </>
        )}
      </ScrollView>

      <GenericFilterModal
        visible={activeModal === "qualifyingTotals"}
        onClose={() => setActiveModal(null)}
        filters={settings.qualifyingTotals}
        onApplyFilters={(filters) => handleApply("qualifyingTotals", filters)}
        onResetFilters={() =>
          handleApply("qualifyingTotals", defaultWidgetSettings.qualifyingTotals)
        }
        sections={(tempFilters) =>
          qualifyingTotalsFilterSections(
            categoriesFromTotals(totalsData),
            tempFilters.event || settings.qualifyingTotals.event,
          )
        }
        resultCount={(tempFilters) =>
          buildQualifyingTotalsWidgetPayload(
            totalsData,
            readWidgetFilters("qualifyingTotals", tempFilters),
          ).rows.length
        }
        resultLabel="weight classes"
      />

      <GenericFilterModal
        visible={activeModal === "standards"}
        onClose={() => setActiveModal(null)}
        filters={settings.standards}
        onApplyFilters={(filters) => handleApply("standards", filters)}
        onResetFilters={() =>
          handleApply("standards", defaultWidgetSettings.standards)
        }
        sections={STANDARDS_FILTER_SECTIONS}
        resultCount={(tempFilters) =>
          buildStandardsWidgetPayload(
            standardsData,
            readWidgetFilters("standards", tempFilters),
          ).rows.length
        }
        resultLabel="standards"
      />

      <GenericFilterModal
        visible={activeModal === "intlRankings"}
        onClose={() => setActiveModal(null)}
        filters={settings.intlRankings}
        onApplyFilters={(filters) => handleApply("intlRankings", filters)}
        onResetFilters={() =>
          handleApply("intlRankings", defaultWidgetSettings.intlRankings)
        }
        sections={(tempFilters) =>
          intlRankingsFilterSections(
            intlRankings,
            tempFilters.meet || settings.intlRankings.meet,
          )
        }
        resultCount={(tempFilters) =>
          buildIntlRankingsWidgetPayload(
            intlRankings,
            readWidgetFilters("intlRankings", tempFilters),
          ).rows.length
        }
        resultLabel="rankings"
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  failure: {
    flex: 0,
  },
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  statusRow: {
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 16,
    padding: 14,
  },
  statusText: {
    flex: 1,
    fontSize: 15,
  },
  card: {
    borderRadius: 12,
    marginBottom: 16,
    overflow: "hidden",
    shadowColor: Palette.shadow,
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  saveButton: {
    minHeight: 52,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  saveButtonContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  disabled: {
    opacity: 0.65,
  },
  saveButtonText: {
    color: Palette.white,
    fontSize: 17,
    fontWeight: "600",
  },
});
