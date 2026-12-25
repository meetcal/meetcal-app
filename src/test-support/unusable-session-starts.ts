import type { SavedSession } from '@/lib/saved-sessions-store';

export const UNUSABLE_SESSION_TIMES: [string, Partial<SavedSession>][] = [
  ['no date', { date: undefined }],
  ['a blank date', { date: '' }],
  ['a day the calendar does not have', { date: '2099-06-31' }],
  ['no start time', { startTime: undefined }],
  ['a blank start time', { startTime: '' }],
  ['a start time that is not a clock time', { startTime: 'TBD' }],
];

export const UNUSABLE_SESSION_STARTS: [string, Partial<SavedSession>, string][] = [
  ...UNUSABLE_SESSION_TIMES.map(([name, session]): [string, Partial<SavedSession>, string] => [
    name,
    session,
    'America/New_York',
  ]),
  ['an unknown zone', {}, 'Mars/Olympus'],
  ['a blank zone', {}, ''],
];
