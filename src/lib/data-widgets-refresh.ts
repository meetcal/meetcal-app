import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { qualifyingTotalsResource } from '@/lib/database/fetch-qualifying-totals';
import { standardsResource } from '@/lib/database/fetch-standards';
import { intlRankingsResource } from '@/lib/database/fetchIntlRankings';
import { startFlight, type Flights } from '@/lib/data/flights';
import type { MutableResource } from '@/lib/data/mutable-resource';
import { loggedAs } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { startupTiming } from '@/lib/startup-timing';
import {
  buildClearedDataWidgetPayloads,
  buildDataWidgetPayloads,
  buildLockedDataWidgetPayloads,
  getDataWidgetWriteCount,
  hasResolvedWidgetFilters,
  isDataWidgetModuleAvailable,
  normalizeWidgetSettings,
  storedWidgetSettings,
  syncDataWidgets,
  widgetSettingsSaved,
  type ClearedDataWidgetPayloads,
  type DataWidgetPayloads,
  type DataWidgetSourceData,
  type WidgetSettings,
} from '@/utils/dataWidgets';
import { installedDataWidgets, type InstalledDataWidgets } from '@/utils/installedDataWidgets';

export const DATA_WIDGET_REFRESH_MIN_INTERVAL_MS = 30 * 60 * 1000;

export const DATA_WIDGET_SOURCE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export const DATA_WIDGET_REFRESH_AFTER_FIRST_SCREEN_MS = 3000;
export const DATA_WIDGET_REFRESH_MAX_LAUNCH_DEFER_MS = 10_000;

export type DataWidgetRefreshOutcome =
  | 'unavailable'
  | 'entitlement-unknown'
  | 'locked'
  | 'throttled'
  | 'no-data'
  | 'no-widgets'
  | 'unresolved'
  | 'superseded'
  | 'unchanged'
  | 'synced';

export interface DataWidgetRefreshDeps {
  now: () => number;
  isAvailable: () => boolean;
  installedWidgets: Effect.Effect<InstalledDataWidgets, Error>;
  launchSettled: Effect.Effect<void, Error>;
  loadSource: (now: number) => Effect.Effect<DataWidgetSourceData | null, Error>;
  loadSettings: Effect.Effect<WidgetSettings, Error>;
  saveSettings: (settings: WidgetSettings) => Effect.Effect<void, Error>;
  sync: (payloads: DataWidgetPayloads | ClearedDataWidgetPayloads) => void;
  getWriteCount: () => number;
}

export type SourceCheckLog = Map<string, number>;

export const widgetSource = Effect.fnUntraced(function* <T>(resource: MutableResource<T, []>, now: number, checkLog: SourceCheckLog) {
  const key = resource.getKey();
  const cached = yield* resource.loadCached().pipe(Effect.catch(() => Effect.succeed(null)));
  const lastConfirmedAt = Math.max(cached?.lastUpdatedAt ?? 0, checkLog.get(key) ?? 0);
  if (cached && now - lastConfirmedAt < DATA_WIDGET_SOURCE_MAX_AGE_MS) return cached.data;
  const answer = yield* Effect.result(resource.revalidateWithCached(cached));
  if (Result.isFailure(answer)) return cached?.data ?? null;
  checkLog.set(key, now);
  return answer.success.data;
});

const sourceCheckLog: SourceCheckLog = new Map();

export const dataWidgetSource = Effect.fnUntraced(function* (now: number) {
  const [totalsData, standardsData, intlRankings] = yield* Effect.all(
    [
      widgetSource(qualifyingTotalsResource, now, sourceCheckLog),
      widgetSource(standardsResource, now, sourceCheckLog),
      widgetSource(intlRankingsResource, now, sourceCheckLog),
    ],
    { concurrency: 'unbounded' },
  );
  if (!totalsData || !standardsData || !intlRankings) return null;
  return { totalsData, standardsData, intlRankings } satisfies DataWidgetSourceData;
});

export const launchSettledAfter = (whenFirstScreen: () => Promise<void>): Effect.Effect<void> =>
  Effect.runSync(
    Effect.cached(
      Effect.promise(whenFirstScreen).pipe(
        Effect.andThen(Effect.sleep(DATA_WIDGET_REFRESH_AFTER_FIRST_SCREEN_MS)),
        Effect.timeoutOption(DATA_WIDGET_REFRESH_MAX_LAUNCH_DEFER_MS),
        Effect.asVoid,
      ),
    ),
  );

const REFRESH = 'refresh';

export function createDataWidgetRefresher(deps: DataWidgetRefreshDeps) {
  const flights: Flights<DataWidgetRefreshOutcome, never, { isSubscribed: boolean }> = new Map();
  let lastStartedAt: number | null = null;
  let lastEntitlement: boolean | null = null;
  let latestEntitlement: boolean | null = null;
  let lastWrite: { signature: string; writeCount: number } | null = null;

  const isLastWrite = (signature: string) =>
    lastWrite !== null &&
    lastWrite.signature === signature &&
    lastWrite.writeCount === deps.getWriteCount();

  const write = (payloads: DataWidgetPayloads | ClearedDataWidgetPayloads, signature: string) => {
    deps.sync(payloads);
    lastWrite = { signature, writeCount: deps.getWriteCount() };
  };

  const lock = (): DataWidgetRefreshOutcome => {
    const payloads = buildLockedDataWidgetPayloads();
    const signature = JSON.stringify(payloads);
    if (isLastWrite(signature)) return 'unchanged';
    write(payloads, signature);
    return 'locked';
  };

  const clearWithoutWidgets = (writeCountAtStart: number): DataWidgetRefreshOutcome => {
    if (deps.getWriteCount() !== writeCountAtStart) return 'superseded';
    const payloads = buildClearedDataWidgetPayloads();
    const signature = JSON.stringify(payloads);
    if (!isLastWrite(signature)) write(payloads, signature);
    return 'no-widgets';
  };

  const run = Effect.gen(function* (): Effect.fn.Return<DataWidgetRefreshOutcome, Error> {
    const writeCountAtStart = deps.getWriteCount();
    yield* deps.launchSettled;
    if ((yield* deps.installedWidgets) === 'none') return clearWithoutWidgets(writeCountAtStart);
    const source = yield* deps.loadSource(deps.now());
    if (!source) return 'no-data';

    const stored = yield* deps.loadSettings;
    const settings = normalizeWidgetSettings(
      stored,
      source.totalsData,
      source.intlRankings,
    );
    if (
      !hasResolvedWidgetFilters(
        settings,
        source.totalsData,
        source.standardsData,
        source.intlRankings,
      )
    ) {
      return 'unresolved';
    }

    if (deps.getWriteCount() !== writeCountAtStart) return 'superseded';

    const payloads = buildDataWidgetPayloads(source, settings);
    const signature = JSON.stringify(payloads);
    if (isLastWrite(signature)) return 'unchanged';

    if (settings !== stored) yield* deps.saveSettings(settings);
    if (deps.getWriteCount() !== writeCountAtStart) return 'superseded';

    write(payloads, signature);
    return 'synced';
  });

  const refreshed = (work: Effect.Effect<DataWidgetRefreshOutcome, Error>): Effect.Effect<DataWidgetRefreshOutcome> =>
    work.pipe(
      bugsAsFailures,
      Effect.catch(loggedAs('no-data' as const, '[Widget] Data widget refresh failed', 'warn')),
      Effect.tap((outcome) =>
        Effect.sync(() => {
          if (outcome === 'no-data' || outcome === 'superseded' || outcome === 'no-widgets') lastStartedAt = null;
          devLog(`[Widget] Data widget refresh: ${outcome}`);
        }),
      ),
    );

  const refresh = (isSubscribed: boolean | null): Effect.Effect<DataWidgetRefreshOutcome> =>
    Effect.withFiber(({ context }): Effect.Effect<DataWidgetRefreshOutcome> => {
      if (!deps.isAvailable()) return Effect.succeed('unavailable');
      if (isSubscribed === null) return Effect.succeed('entitlement-unknown');
      latestEntitlement = isSubscribed;
      const flight = flights.get(REFRESH);
      if (flight) {
        if (flight.details.isSubscribed === isSubscribed) return flight.result;
        return flight.result.pipe(
          Effect.flatMap(() => (latestEntitlement === isSubscribed ? refresh(isSubscribed) : Effect.succeed('superseded'))),
        );
      }
      const now = deps.now();
      if (
        lastEntitlement === isSubscribed &&
        lastStartedAt !== null &&
        now - lastStartedAt < DATA_WIDGET_REFRESH_MIN_INTERVAL_MS
      ) {
        return Effect.succeed('throttled');
      }
      lastStartedAt = now;
      lastEntitlement = isSubscribed;
      return startFlight(context, flights, REFRESH, refreshed(isSubscribed ? run : Effect.sync(lock)), { isSubscribed });
    });

  return { refresh };
}

export const { refresh: dataWidgetsRefreshed } = createDataWidgetRefresher({
  now: () => Date.now(),
  isAvailable: isDataWidgetModuleAvailable,
  installedWidgets: installedDataWidgets,
  launchSettled: launchSettledAfter(() => startupTiming.whenFirstScreen()),
  loadSource: dataWidgetSource,
  loadSettings: storedWidgetSettings,
  saveSettings: widgetSettingsSaved,
  sync: syncDataWidgets,
  getWriteCount: getDataWidgetWriteCount,
});
