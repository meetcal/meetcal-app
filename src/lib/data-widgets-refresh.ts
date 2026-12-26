import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { qualifyingTotalsResource } from '@/lib/database/fetch-qualifying-totals';
import { standardsResource } from '@/lib/database/fetch-standards';
import { intlRankingsResource } from '@/lib/database/fetchIntlRankings';
import type { MutableResource } from '@/lib/data/mutable-resource';
import { promised } from '@/lib/effects';
import { devLog } from '@/lib/logger';
import { startupTiming } from '@/lib/startup-timing';
import {
  buildClearedDataWidgetPayloads,
  buildDataWidgetPayloads,
  buildLockedDataWidgetPayloads,
  getDataWidgetWriteCount,
  hasResolvedWidgetFilters,
  isDataWidgetModuleAvailable,
  loadWidgetSettings,
  normalizeWidgetSettings,
  saveWidgetSettings,
  syncDataWidgets,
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
  installedWidgets: () => Promise<InstalledDataWidgets>;
  launchSettled: () => Promise<void>;
  loadSource: (now: number) => Promise<DataWidgetSourceData | null>;
  loadSettings: () => Promise<WidgetSettings>;
  saveSettings: (settings: WidgetSettings) => Promise<void>;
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

let launchWait: Promise<void> | null = null;

export function afterLaunchSettles(
  whenFirstScreen: () => Promise<void> = () => startupTiming.whenFirstScreen(),
): Promise<void> {
  launchWait ??= new Promise<void>((resolve) => {
    const cap = setTimeout(resolve, DATA_WIDGET_REFRESH_MAX_LAUNCH_DEFER_MS);
    void whenFirstScreen().then(() => {
      setTimeout(() => {
        clearTimeout(cap);
        resolve();
      }, DATA_WIDGET_REFRESH_AFTER_FIRST_SCREEN_MS);
    });
  });
  return launchWait;
}

export function resetLaunchWaitForTests(): void {
  launchWait = null;
}

export function createDataWidgetRefresher(deps: DataWidgetRefreshDeps) {
  let inFlight: Promise<DataWidgetRefreshOutcome> | null = null;
  let inFlightEntitlement: boolean | null = null;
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

  const runLocked = async (): Promise<DataWidgetRefreshOutcome> => {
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

  const run = async (): Promise<DataWidgetRefreshOutcome> => {
    const writeCountAtStart = deps.getWriteCount();
    await deps.launchSettled();
    if ((await deps.installedWidgets()) === 'none') return clearWithoutWidgets(writeCountAtStart);
    const source = await deps.loadSource(deps.now());
    if (!source) return 'no-data';

    const stored = await deps.loadSettings();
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

    if (settings !== stored) await deps.saveSettings(settings);
    if (deps.getWriteCount() !== writeCountAtStart) return 'superseded';

    write(payloads, signature);
    return 'synced';
  };

  const refresh = (isSubscribed: boolean | null): Promise<DataWidgetRefreshOutcome> => {
    if (!deps.isAvailable()) return Promise.resolve('unavailable');
    if (isSubscribed === null) return Promise.resolve('entitlement-unknown');
    latestEntitlement = isSubscribed;
    if (inFlight) {
      if (inFlightEntitlement === isSubscribed) return inFlight;
      return inFlight.then(() =>
        latestEntitlement === isSubscribed ? refresh(isSubscribed) : ('superseded' as const),
      );
    }
    const now = deps.now();
    if (
      lastEntitlement === isSubscribed &&
      lastStartedAt !== null &&
      now - lastStartedAt < DATA_WIDGET_REFRESH_MIN_INTERVAL_MS
    ) {
      return Promise.resolve('throttled');
    }
    lastStartedAt = now;
    lastEntitlement = isSubscribed;
    inFlightEntitlement = isSubscribed;
    inFlight = (isSubscribed ? run() : runLocked())
      .catch((error: unknown) => {
        console.warn('[Widget] Data widget refresh failed', error);
        return 'no-data' as const;
      })
      .then((outcome) => {
        if (outcome === 'no-data' || outcome === 'superseded' || outcome === 'no-widgets') lastStartedAt = null;
        devLog(`[Widget] Data widget refresh: ${outcome}`);
        return outcome;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  return { refresh };
}

const defaultRefresher = createDataWidgetRefresher({
  now: () => Date.now(),
  isAvailable: isDataWidgetModuleAvailable,
  installedWidgets: installedDataWidgets,
  launchSettled: () => afterLaunchSettles(),
  loadSource: (now) => promised(dataWidgetSource(now)),
  loadSettings: loadWidgetSettings,
  saveSettings: saveWidgetSettings,
  sync: syncDataWidgets,
  getWriteCount: getDataWidgetWriteCount,
});

export function refreshDataWidgets(
  isSubscribed: boolean | null,
): Promise<DataWidgetRefreshOutcome> {
  return defaultRefresher.refresh(isSubscribed);
}
