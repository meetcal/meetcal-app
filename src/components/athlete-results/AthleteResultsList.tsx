import { athleteResultsStyles as styles } from "@/components/athlete-results/athleteResultsStyles";
import { AthleteStats } from "@/components/athlete-results/AthleteStats";
import { LifterChoiceList } from "@/components/athlete-results/LifterChoiceList";
import type { MeetResultCardProps } from "@/components/athlete-results/MeetResultCard";
import { PartialResultsStatus } from "@/components/athlete-results/PartialResultsStatus";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingLabel } from "@/components/ui/LoadingLabel";
import { ThemedText } from "@/components/ui/ThemedText";
import type { LifterChoice, PRIndexes } from "@/data/types/athletes";
import { useAppColors, type AppColors } from "@/hooks/useAppColors";
import type { AthleteResultsState } from "@/hooks/useAthleteResults";
import { useIsOffline } from "@/hooks/useIsOffline";
import { NO_PR } from "@/lib/api/api-athlete-mappers";
import { meetResultKey } from "@/lib/athlete-result-display";
import { canRetryFullHistory, partialResultsStatus, showsCareerStats } from "@/lib/athlete-results-load";
import { loadFailureCopy } from "@/lib/load-failure";
import type { AthleteMeetResult } from "@/types/athlete-results";
import { FlashList } from "@shopify/flash-list";
import React, { useCallback, useMemo, type ComponentType, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";

const NO_PR_INDEXES: PRIndexes = { snatch: NO_PR, cj: NO_PR, total: NO_PR };

function ResultsPlaceholder({
  athleteName,
  results,
  isOffline,
  colors,
}: {
  athleteName: string;
  results: AthleteResultsState;
  isOffline: boolean;
  colors: AppColors;
}) {
  const failure = loadFailureCopy("Results", isOffline);
  return (
    <View style={[styles.card, { backgroundColor: colors.card, marginTop: 16 }]}>
      {results.loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.secondaryText} />
          <LoadingLabel label="" style={[styles.loadingLabel, { color: colors.secondaryText }]} />
        </View>
      ) : results.loadFailed ? (
        <EmptyState
          title={failure.title}
          message={failure.message}
          actionLabel="Retry"
          onActionPress={results.retryLoad}
        />
      ) : (
        <View style={styles.emptyStateContainer}>
          <ThemedText style={[styles.emptyStateText, { color: colors.secondaryText }]}>
            No meet results found for{" "}
            {athleteName}
          </ThemedText>
        </View>
      )}
    </View>
  );
}

export function AthleteResultsList({
  athleteName,
  results,
  header,
  ResultCard,
  bottomInset,
  onChooseLifter,
  onChooseOther,
}: {
  athleteName: string;
  results: AthleteResultsState;
  header?: ReactNode;
  ResultCard: ComponentType<MeetResultCardProps>;
  bottomInset: number;
  onChooseLifter: (lifter: LifterChoice) => void;
  onChooseOther: () => void;
}) {
  const colors = useAppColors();
  const { isOffline } = useIsOffline();
  const { loading, athleteResults, details, choice, rowsSource, loadOutcome, retryLoad } = results;

  const careerStats = showsCareerStats(rowsSource);
  const prIndexes = careerStats && details ? details.prs : NO_PR_INDEXES;
  const partialStatus = partialResultsStatus({
    source: rowsSource,
    outcome: loadOutcome,
    isOffline,
  });

  const cardExtraData = useMemo(() => ({ prIndexes, colors }), [prIndexes, colors]);
  const renderResultCard = useCallback(
    ({ item, index }: { item: AthleteMeetResult; index: number }) => (
      <ResultCard
        result={item}
        colors={colors}
        isSnatchPR={index === prIndexes.snatch}
        isCJPR={index === prIndexes.cj}
        isTotalPR={index === prIndexes.total}
        isFirst={index === 0}
      />
    ),
    [ResultCard, colors, prIndexes],
  );

  const showsRows = !choice && !loading && athleteResults.length > 0;
  const aboveRows = choice ? (
    <LifterChoiceList
      choice={choice}
      colors={colors}
      onChooseLifter={onChooseLifter}
      onChooseOther={onChooseOther}
    />
  ) : showsRows ? (
    <>
      {partialStatus ? (
        <PartialResultsStatus
          status={partialStatus}
          canRetry={canRetryFullHistory(loadOutcome)}
          onRetry={retryLoad}
          colors={colors}
        />
      ) : null}
      {careerStats ? <AthleteStats results={athleteResults} colors={colors} /> : null}
    </>
  ) : (
    <ResultsPlaceholder
      athleteName={athleteName}
      results={results}
      isOffline={isOffline}
      colors={colors}
    />
  );

  return (
    <FlashList
      data={showsRows ? athleteResults : []}
      extraData={cardExtraData}
      keyExtractor={meetResultKey}
      renderItem={renderResultCard}
      ListHeaderComponent={
        <>
          {header}
          {aboveRows}
        </>
      }
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingBottom: bottomInset,
      }}
    />
  );
}
