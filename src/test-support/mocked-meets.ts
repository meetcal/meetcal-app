import type { Meet } from '@/data/types/meet';
import { attempting } from '@/lib/effects';
import * as Effect from 'effect/Effect';

export const mockedMeetsStorage = (stored: () => Promise<Meet[]>) => ({
  cachedMeets: attempting(stored),
  meetsListSaved: () => Effect.void,
});

export const mockedMeetDownloads = (isDownloaded: (meet: string) => Promise<boolean>) => ({
  withDownloadDates: (_meets: Meet[], save: Effect.Effect<void>) => save,
  explicitlyDownloaded: (meet: string) => attempting(() => isDownloaded(meet)),
});

export const mockedMeetsRequests = (listed: () => Promise<Meet[]>, named: (name: string) => Promise<Meet | null>) => ({
  meetsList: attempting(listed),
  meetByName: (name: string) => attempting(() => named(name)),
});
