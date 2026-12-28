import {
  getMockAthletesWithSession,
  getMockSchedule,
  mockMeetDisabled,
  mockMeetEnabled,
} from '@/config/dev-mock-meet';
import type { MeetName } from '@/data/types/meet';
import { scheduleResource } from '@/lib/database/schedule-resource';
import { isolateApiTests } from '@/test-support/api-test-state';
import { fetchAthletesWithSession, fetchRosterTagged } from '@/test-support/promised';
import { answer, installTransport } from '@/test-support/recording-transport';
import { clearStorage } from '@/test-support/stored';
import { promised } from '@/test-support/promising';

isolateApiTests();

const MOCKED = 'Mocked Meet' as MeetName;
const OTHER = 'Other Meet' as MeetName;

describe('a meet mocked in development', () => {
  beforeEach(async () => {
    clearStorage();
    await promised(mockMeetEnabled(MOCKED));
  });

  afterEach(() => promised(mockMeetDisabled));

  it('shows its mock schedule, session athletes and start list without asking the server', async () => {
    const { transport } = installTransport(answer([]));

    expect((await promised(scheduleResource.revalidate(MOCKED))).data).toEqual(getMockSchedule(MOCKED));
    await expect(fetchAthletesWithSession(MOCKED, 1, 'Red')).resolves.toEqual(getMockAthletesWithSession(MOCKED, 1, 'Red'));
    await expect(fetchRosterTagged(MOCKED, null)).resolves.toMatchObject({ value: getMockAthletesWithSession(MOCKED) });
    expect(transport).not.toHaveBeenCalled();
  });

  it('leaves every other meet to the server', async () => {
    const { dataCalls } = installTransport(answer([]));

    await expect(fetchAthletesWithSession(OTHER, 1, 'Red')).resolves.toEqual([]);
    await promised(scheduleResource.revalidate(OTHER));
    expect(dataCalls().map((call) => call.fn)).toEqual(['meets:athletesSessions', 'meets:schedule']);
  });
});
