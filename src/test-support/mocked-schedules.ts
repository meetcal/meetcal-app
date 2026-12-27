import { attempting } from '@/lib/effects';
import type { Schedule } from '@/types/schedule';

export const mockStoredSchedule = jest.fn<Promise<Schedule>, [string]>(async () => []);
export const mockServerSchedule = jest.fn<Promise<Schedule>, [string]>(async () => []);

export const mockedScheduleReads = {
  getMeetSchedule: (meet: string) => mockStoredSchedule(meet),
  storedScheduleOrEmpty: (meet: string) => attempting(() => mockStoredSchedule(meet)),
};

export const mockedScheduleRequests = {
  meetSchedule: (meet: string) => attempting(() => mockServerSchedule(meet)),
};

export const mockLatestSchedule = jest.fn(async (): Promise<{ schedule: Schedule }> => ({ schedule: [] }));

export const mockedLatestSchedule = { latestSchedule: () => attempting(mockLatestSchedule) };
