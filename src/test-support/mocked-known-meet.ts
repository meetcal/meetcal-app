import type { Meet } from '@/data/types/meet';
import { attempting } from '@/lib/effects';

export const mockFetchMeetByName = jest.fn<Promise<Meet | null>, [string]>(async () => null);

export const mockedKnownMeet = { knownMeet: (name: string) => attempting(() => mockFetchMeetByName(name)) };
