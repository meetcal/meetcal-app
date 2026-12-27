import { attempting } from '@/lib/effects';

type DownloadsMock = {
  ids: () => Promise<Set<string>>;
  record: (meet: string, downloaded: boolean, options: { endDate?: string }) => Promise<void>;
};

export const mockedDownloads = (mocks: () => DownloadsMock) => ({
  withDownloadSnapshot: <A>(read: A) => read,
  recoveredMeetIds: attempting(() => mocks().ids()),
  recordedDownloads: attempting(async () => Array.from(await mocks().ids(), (meet) => ({ meet }))),
  downloadRecorded: (meet: string, endDate?: string) => attempting(() => mocks().record(meet, true, { endDate })),
});

export const mockedPrefetch = (prefetch: (meet: string, options?: unknown) => Promise<void>) =>
  (meet: string, options?: unknown) => attempting(() => prefetch(meet, options));
