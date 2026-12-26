import { AppState, type NativeEventSubscription } from 'react-native';
import type { MeetName } from '@/data/types/meet';
import { scheduleResource } from '@/lib/database/schedule-resource';
import { isNetworkAvailable, onReconnect } from '@/lib/networkUtils';
import { isMeetExplicitlyDownloaded } from './meet-downloads-registry';
import { isOfflineCopy } from './meet-package-health';
import { promised } from '../effects';
import { prefetchCriticalMeetData, prefetchMeetData, PrefetchIncomplete } from './meet-manager';
import { captureClearEpoch, isClearRunning, wasClearedSince } from './offline-clears';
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

  public async syncIfNeeded(): Promise<void> {
    if (this.isSyncing) {
      devLog('Already syncing, skipping...');
      return;
    }

    const previousSyncStartedAt = this.lastSyncStartedAt;
    const epoch = captureClearEpoch();
    try {
      this.isSyncing = true;
      const hasNetwork = await isNetworkAvailable();
      if (!hasNetwork) {
        return;
      }
      const downloaded = await isMeetExplicitlyDownloaded(this.meetId);
      const isSavedTogether = downloaded || (await promised(isOfflineCopy(this.meetId)));
      const cleared = () => isClearRunning(this.meetId) || wasClearedSince(this.meetId, epoch);
      if (cleared()) return;
      this.lastSyncStartedAt = Date.now();
      let isRefreshed = true;
      if (downloaded) {
        await prefetchMeetData(this.meetId).catch(async (error: unknown) => {
          if (cleared()) throw error;
          isRefreshed = await prefetchCriticalMeetData(this.meetId);
          if (!(error instanceof PrefetchIncomplete && error.refused)) throw error;
        });
      } else if (isSavedTogether) isRefreshed = await prefetchCriticalMeetData(this.meetId);
      else await scheduleResource.revalidate(this.meetId);
      if (!isRefreshed) this.lastSyncStartedAt = previousSyncStartedAt;
    } catch (error) {
      this.lastSyncStartedAt = previousSyncStartedAt;
      console.error('Sync failed:', error);
      throw error;
    } finally {
      this.isSyncing = false;
      const reconnected = this.reconnectedWhileSyncing;
      this.reconnectedWhileSyncing = false;
      if (reconnected && this.disconnect && this.isSyncDue()) this.runInBackground();
    }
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
