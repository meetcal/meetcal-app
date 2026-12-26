import * as Effect from 'effect/Effect';
import { AppState, type NativeEventSubscription } from 'react-native';
import type { MeetName } from '@/data/types/meet';
import { scheduleResource } from '@/lib/database/schedule-resource';
import { logged } from '@/lib/device-storage';
import { attempting, bugsAsFailures, promised } from '@/lib/effects';
import { isNetworkAvailable, onReconnect } from '@/lib/networkUtils';
import { explicitlyDownloaded } from './meet-downloads-registry';
import { isOfflineCopy } from './meet-package-health';
import { prefetchCriticalMeetData, prefetchMeetData, PrefetchIncomplete } from './meet-manager';
import { captureClearEpoch, isClearRunning, wasClearedSince, type ClearEpoch } from './offline-clears';
import { devLog } from '../logger';

const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const SYNC_TICK_SLACK_MS = 30 * 1000;

export class SyncManager {
  private syncInterval: ReturnType<typeof setInterval> | null = null;
  private appStateSubscription: NativeEventSubscription | null = null;
  private disconnect?: () => void;
  private isSyncing = false;
  private reconnectedWhileSyncing = false;
  private lastSyncStartedAt: number | null = null;
  private meetId: MeetName;

  constructor(meetId: MeetName) {
    this.meetId = meetId;
  }

  public start() {
    this.startPeriodicSync();
    this.disconnect?.();
    this.disconnect = onReconnect(() => {
      if (this.isSyncing) this.reconnectedWhileSyncing = true;
      else if (this.isSyncDue()) this.runInBackground();
    });
    this.appStateSubscription?.remove();
    this.appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !this.isSyncDue()) return;
      this.runInBackground();
    });
  }

  private isSyncDue(now: number = Date.now(), slackMs = 0): boolean {
    if (this.lastSyncStartedAt === null) return true;
    const elapsed = now - this.lastSyncStartedAt;
    return elapsed < 0 || elapsed >= SYNC_INTERVAL_MS - slackMs;
  }

  private runInBackground() {
    this.syncIfNeeded().catch((error) => {
      console.error('Periodic sync failed:', error);
    });
  }

  private startPeriodicSync() {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
    }

    this.syncInterval = setInterval(() => {
      if (this.isSyncDue(Date.now(), SYNC_TICK_SLACK_MS)) this.runInBackground();
    }, SYNC_INTERVAL_MS);
  }

  public syncIfNeeded(): Promise<void> {
    return promised(Effect.suspend(() => this.syncedUnlessRunning()));
  }

  private syncedUnlessRunning() {
    if (this.isSyncing) return Effect.sync(() => devLog('Already syncing, skipping...'));

    this.isSyncing = true;
    return this.synced(captureClearEpoch()).pipe(
      bugsAsFailures,
      Effect.tapError((failure) => {
        this.lastSyncStartedAt = null;
        return logged('Sync failed:')(failure);
      }),
      Effect.ensuring(Effect.sync(() => this.ended())),
    );
  }

  private ended() {
    this.isSyncing = false;
    const reconnected = this.reconnectedWhileSyncing;
    this.reconnectedWhileSyncing = false;
    if (reconnected && this.disconnect && this.isSyncDue()) this.runInBackground();
  }

  private synced(startedAt: ClearEpoch) {
    const isCleared = () => isClearRunning(this.meetId) || wasClearedSince(this.meetId, startedAt);
    return Effect.gen({ self: this }, function* () {
      if (!(yield* Effect.promise(isNetworkAvailable))) return;
      const isDownloaded = yield* explicitlyDownloaded(this.meetId);
      const isSavedTogether = isDownloaded || (yield* isOfflineCopy(this.meetId));
      if (isCleared()) return;
      this.lastSyncStartedAt = Date.now();
      let isRefreshed = true;
      if (isDownloaded) isRefreshed = yield* this.downloadSynced(isCleared);
      else if (isSavedTogether) isRefreshed = yield* this.pairSynced();
      else yield* scheduleResource.revalidate(this.meetId);
      if (!isRefreshed || isCleared()) this.lastSyncStartedAt = null;
    });
  }

  private pairSynced() {
    return attempting(() => prefetchCriticalMeetData(this.meetId));
  }

  private downloadSynced(isCleared: () => boolean) {
    return attempting(() => prefetchMeetData(this.meetId)).pipe(
      Effect.as(true),
      Effect.catch((failure) => {
        if (isCleared()) return Effect.fail(failure);
        const isRefused = failure.cause instanceof PrefetchIncomplete && failure.cause.refused;
        return this.pairSynced().pipe(Effect.flatMap((isRefreshed) => (isRefused ? Effect.succeed(isRefreshed) : Effect.fail(failure))));
      }),
    );
  }

  public stopSync() {
    this.disconnect?.();
    this.disconnect = undefined;
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
  }
}
