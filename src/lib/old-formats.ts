export type OldFormat = { stored: string; lastWritten: string; lastWrittenBy: string; readUntil: string };

export const OLD_FORMATS = {
  subscriptionCacheInAsyncStorage: {
    stored: 'The subscription state in AsyncStorage, under subscription_cache_v2',
    lastWritten: '2026-09-23',
    lastWrittenBy: '112d3ebd',
    readUntil: '2027-03-23',
  },
  savedSessionsBeforeTheOutbox: {
    stored: 'Saved sessions no outbox entry covers, which the server may never have received',
    lastWritten: '2026-09-23',
    lastWrittenBy: 'd4dda81d',
    readUntil: '2027-09-23',
  },
  athleteBestsWithoutVersion: {
    stored: 'Athlete bests without a version or a fetch time',
    lastWritten: '2026-10-11',
    lastWrittenBy: '0da563b5',
    readUntil: '2027-04-11',
  },
  athleteKeysBeforeNfc: {
    stored: 'Athlete history and bests under a name whose accents are not in Unicode NFC',
    lastWritten: '2026-10-13',
    lastWrittenBy: '452fe12b',
    readUntil: '2027-04-13',
  },
  clubMeetsAsAthletes: {
    stored: "A club's meets as the rows of its athletes",
    lastWritten: '2026-10-22',
    lastWrittenBy: '5ec67611',
    readUntil: '2027-04-22',
  },
  resultRowsWithId: {
    stored: 'Lifting results with an id',
    lastWritten: '2026-11-11',
    lastWrittenBy: '89523c75',
    readUntil: '2027-05-11',
  },
} as const satisfies Record<string, OldFormat>;

export function readOldFormat<T>(_name: keyof typeof OLD_FORMATS, read: () => T): T {
  return read();
}
