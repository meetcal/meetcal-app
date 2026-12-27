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

type MeetManager = typeof import('@/lib/database/meet-manager');
type FullRequest = Parameters<MeetManager['fullMeetPrefetched']>;
type QuickRequest = Parameters<MeetManager['quickMeetPrefetched']>;
type WarmRequest = Parameters<MeetManager['meetWarmed']>;

export const mockPrefetchMeetData = jest.fn<Promise<void>, FullRequest>(async () => {});
export const mockPrefetchCriticalMeetData = jest.fn<Promise<boolean>, QuickRequest>(async () => true);
export const mockWarmMeetData = jest.fn<Promise<void>, WarmRequest>(async () => {});

export const mockedMeetManager = {
  fullMeetPrefetched: (...args: FullRequest) => attempting(() => mockPrefetchMeetData(...args)),
  quickMeetPrefetched: (...args: QuickRequest) => attempting(() => mockPrefetchCriticalMeetData(...args)),
  meetWarmed: (...args: WarmRequest) => attempting(() => mockWarmMeetData(...args)),
};
