import * as Effect from 'effect/Effect';

type DownloadsMock = {
  ids: () => Promise<Set<string>>;
  record: (meet: string, downloaded: boolean, options: { endDate?: string }) => Promise<void>;
};

export const mockedDownloads = (mocks: () => DownloadsMock) => ({
  getExplicitlyDownloadedMeetIds: () => mocks().ids(),
  downloadRecorded: (meet: string, endDate?: string) => Effect.promise(() => mocks().record(meet, true, { endDate })),
});
