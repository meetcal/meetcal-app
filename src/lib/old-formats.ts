export type OldFormat = { stored: string; shippedWithoutWriterOn: string; writerRemovedBy: string; readUntil: string };

export const OLD_FORMATS = {
  subscriptionCacheInAsyncStorage: {
    stored: 'The subscription state in AsyncStorage, under subscription_cache_v2',
    shippedWithoutWriterOn: '2026-10-14',
    writerRemovedBy: '112d3ebd',
    readUntil: '2027-04-14',
  },
  savedSessionsBeforeTheOutbox: {
    stored: 'Saved sessions no outbox entry covers, which the server may never have received',
    shippedWithoutWriterOn: '2026-10-14',
    writerRemovedBy: 'd4dda81d',
    readUntil: '2027-10-14',
  },
  athleteBestsWithoutVersion: {
    stored: 'Athlete bests without a version or a fetch time',
    shippedWithoutWriterOn: '2026-10-14',
    writerRemovedBy: '0da563b5',
    readUntil: '2027-04-14',
  },
  athleteKeysBeforeNfc: {
    stored: 'Athlete history and bests under a name whose accents are not in Unicode NFC',
    shippedWithoutWriterOn: '2026-10-14',
    writerRemovedBy: '452fe12b',
    readUntil: '2027-04-14',
  },
  clubMeetsAsAthletes: {
    stored: "A club's meets as the rows of its athletes",
    shippedWithoutWriterOn: '2026-10-22',
    writerRemovedBy: '5ec67611',
    readUntil: '2027-04-22',
  },
  resultRowsWithId: {
    stored: 'Lifting results with an id',
    shippedWithoutWriterOn: '2026-11-12',
    writerRemovedBy: '89523c75',
    readUntil: '2027-05-12',
  },
  unknownVenueParts: {
    stored: "A meet's venue with the word Unknown for a part nobody knows",
    shippedWithoutWriterOn: '2026-12-25',
    writerRemovedBy: 'a5a2f0c2',
    readUntil: '2027-06-25',
  },
  rankingsWithoutRank: {
    stored: 'National rankings without the rank Convex answers',
    shippedWithoutWriterOn: '2026-12-25',
    writerRemovedBy: '49753494',
    readUntil: '2027-06-25',
  },
  downloadsInSeparateCopies: {
    stored: "A downloaded meet's schedule and roster as separate copies, with no package sync time",
    shippedWithoutWriterOn: '2026-12-26',
    writerRemovedBy: 'pull request PRNUM',
    readUntil: '2027-06-26',
  },
} as const satisfies Record<string, OldFormat>;

export function readOldFormat<T>(_name: keyof typeof OLD_FORMATS, read: () => T): T {
  return read();
}
