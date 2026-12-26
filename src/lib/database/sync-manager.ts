import * as Effect from 'effect/Effect';
import { AppState, type NativeEventSubscription } from 'react-native';
import type { MeetName } from '@/data/types/meet';
import { scheduleResource } from '@/lib/database/schedule-resource';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures, promised } from '@/lib/effects';
import { isNetworkAvailable } from '@/lib/networkUtils';
import { devLog } from '../logger';

const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const SYNC_TICK_SLACK_MS = 30 * 1000;

export class SyncManager {
  private syncInterval: ReturnType<typeof setInterval> | null = null;
  private appStateSubscription: NativeEventSubscription | null = null;
  private isSyncing = false;
  private lastSyncStartedAt: number | null = null;
  private meetId: MeetName;

  constructor(meetId: MeetName) {
    this.meetId = meetId;
  }

  public start() {
    this.startPeriodicSync();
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

    const previousSyncStartedAt = this.lastSyncStartedAt;
    this.isSyncing = true;
    return this.synced().pipe(
      bugsAsFailures,
      Effect.tapError((failure) => {
        this.lastSyncStartedAt = previousSyncStartedAt;
        return logged('Sync failed:')(failure);
      }),
      Effect.ensuring(
        Effect.sync(() => {
          this.isSyncing = false;
        }),
      ),
    );
  }

  private synced() {
    return Effect.gen({ self: this }, function* () {
      if (!(yield* Effect.promise(isNetworkAvailable))) return;
      this.lastSyncStartedAt = Date.now();
      yield* scheduleResource.revalidate(this.meetId);
    });
  }

  public stopSync() {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
  }
}
