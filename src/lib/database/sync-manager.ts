import { AppState, type NativeEventSubscription } from 'react-native';
import type { MeetName } from '@/data/types/meet';
import { markMeetScheduleVerified } from '@/lib/database/meet-data-saves';
import { scheduleResource } from '@/lib/database/schedule-resource';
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

  public async syncIfNeeded(): Promise<void> {
    if (this.isSyncing) {
      devLog('Already syncing, skipping...');
      return;
    }

    const previousSyncStartedAt = this.lastSyncStartedAt;
    try {
      this.isSyncing = true;
      const hasNetwork = await isNetworkAvailable();
      if (!hasNetwork) {
        return;
      }
      this.lastSyncStartedAt = Date.now();

      const result = await scheduleResource.revalidate(this.meetId);
      if (!result.changed) await markMeetScheduleVerified(this.meetId);
    } catch (error) {
      this.lastSyncStartedAt = previousSyncStartedAt;
      console.error('Sync failed:', error);
      throw error;
    } finally {
      this.isSyncing = false;
    }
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
