import type { Meet } from '@/data/types/meet';
import {
  chooseLaunchMeet,
  decideAfterFreshList,
  decideAfterShownMeetLookup,
  decideAfterStoredMeetLookup,
  decideBeforeAnyList,
  decideFromFirstList,
  isMeetCompleted,
} from '@/lib/launch-meet';

function meet(name: string, dates: { start: string; end: string }, overrides: Partial<Meet> = {}): Meet {
  return {
    id: name,
    name,
    venue: { name: 'Venue', address: { street: '1 Main', city: 'Denver', state: 'CO', zip: '80202' } },
    time: {
      timeZone: 'America/Los_Angeles',
      timeZoneIdentifier: 'America/Los_Angeles',
      abbreviation: 'PDT',
      utcOffset: 7,
    },
    dates,
    status: 'upcoming',
    ...overrides,
  };
}

const JUNE = { start: '2026-06-20', end: '2026-06-22' };

describe('isMeetCompleted', () => {
  it('trusts a completed status whatever the dates say', () => {
    expect(isMeetCompleted(meet('A', JUNE, { status: 'completed' }), new Date('2026-06-01T00:00:00Z'))).toBe(true);
  });

  it('is not over until its last day has ended in the meet zone', () => {
    expect(isMeetCompleted(meet('A', JUNE), new Date('2026-06-23T06:30:00Z'))).toBe(false);
    expect(isMeetCompleted(meet('A', JUNE), new Date('2026-06-23T07:01:00Z'))).toBe(true);
  });

  it('reads a meet with no known zone on the last calendar on Earth', () => {
    const unknown = meet('A', JUNE, { timeZoneUnknown: true });
    expect(isMeetCompleted(unknown, new Date('2026-06-23T11:00:00Z'))).toBe(false);
    expect(isMeetCompleted(unknown, new Date('2026-06-23T12:01:00Z'))).toBe(true);
  });

  it('falls back to the start date, and is never over without a date', () => {
    expect(isMeetCompleted(meet('A', { start: '2026-06-20', end: '' }), new Date('2026-06-22T12:00:00Z'))).toBe(true);
    expect(isMeetCompleted(meet('A', { start: '', end: '' }), new Date('2030-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('chooseLaunchMeet', () => {
  const now = new Date('2026-06-25T12:00:00Z');
  const ended = meet('Ended', JUNE);
  const ongoing = meet('Ongoing', { start: '2026-06-24', end: '2026-06-26' });
  const later = meet('Later', { start: '2026-07-10', end: '2026-07-12' });

  it('keeps the stored meet while it is not over', () => {
    expect(chooseLaunchMeet([ended, ongoing, later], 'Later', now)).toBe(later);
  });

  it('opens on the first meet that is not over once the stored meet has ended', () => {
    expect(chooseLaunchMeet([ended, ongoing, later], 'Ended', now)).toBe(ongoing);
  });

  it('skips ended meets at the top of the list with nothing stored', () => {
    expect(chooseLaunchMeet([ended, later], null, now)).toBe(later);
    expect(chooseLaunchMeet([ended, later], 'Not Listed', now)).toBe(later);
  });

  it('keeps the stored meet, then the first, when every meet is over', () => {
    const alsoEnded = meet('Also Ended', JUNE);
    expect(chooseLaunchMeet([ended, alsoEnded], 'Also Ended', now)).toBe(alsoEnded);
    expect(chooseLaunchMeet([ended, alsoEnded], null, now)).toBe(ended);
  });

  it('has nothing to open with no meets', () => {
    expect(chooseLaunchMeet([], 'Ended', now)).toBeNull();
  });
});

describe('the launch decisions', () => {
  const now = new Date('2026-06-25T12:00:00Z');
  const ended = meet('Ended', JUNE);
  const ongoing = meet('Ongoing', { start: '2026-06-24', end: '2026-06-26' });
  const later = meet('Later', { start: '2026-07-10', end: '2026-07-12' });
  const archived = meet('Archived', { start: '2026-08-01', end: '2026-08-02' });
  describe('decideFromFirstList', () => {
    const first = { fromCache: true, stored: null, storedDetailsRaw: null, now };

    it('opens the choice from the list', () => {
      expect(decideFromFirstList({ ...first, meets: [ended, ongoing], stored: 'Ended' })).toEqual({
        select: ongoing,
        lookUpStoredMeet: null,
        persistDetails: null,
      });
    });

    it('waits for the lookup of a stored meet the list does not have', () => {
      const waiting = { select: null, lookUpStoredMeet: 'Archived', persistDetails: null };
      expect(decideFromFirstList({ ...first, meets: [ongoing], stored: 'Archived' })).toEqual(waiting);
      expect(decideFromFirstList({ ...first, meets: [], stored: 'Archived' })).toEqual(waiting);
    });

    it('opens nothing with no meets and nothing stored', () => {
      expect(decideFromFirstList({ ...first, meets: [] })).toEqual({ select: null, lookUpStoredMeet: null, persistDetails: null });
    });

    it('rewrites the stored details only when a fresh list corrects them', () => {
      const listed = { ...later, venueMapPdfUrl: null, venueMapAppleUrl: null };
      const outdated = JSON.stringify({ ...listed, venue: { ...listed.venue, name: 'Old Hall' } });
      const input = { ...first, meets: [listed], stored: 'Later', storedDetailsRaw: outdated };
      expect(decideFromFirstList({ ...input, fromCache: false }).persistDetails).toBe(listed);
      expect(decideFromFirstList(input).persistDetails).toBeNull();
      expect(decideFromFirstList({ ...input, fromCache: false, storedDetailsRaw: JSON.stringify(listed) }).persistDetails).toBeNull();
    });
  });

  describe('decideAfterStoredMeetLookup', () => {
    it('opens a stored meet the lookup found, and keeps its details', () => {
      const decision = decideAfterStoredMeetLookup({ stored: 'Archived', found: archived, lookupFailed: false, meets: [ongoing], now });
      expect(decision).toEqual({ select: archived, persistDetails: archived, clearStored: false });
    });

    it('forgets a stored meet the lookup says is gone and opens the cached choice', () => {
      const decision = decideAfterStoredMeetLookup({ stored: 'Archived', found: null, lookupFailed: false, meets: [ended, ongoing], now });
      expect(decision).toEqual({ select: ongoing, persistDetails: null, clearStored: true });
    });

    it('passes over an ended stored meet the lookup found', () => {
      const decision = decideAfterStoredMeetLookup({ stored: 'Ended', found: ended, lookupFailed: false, meets: [ongoing], now });
      expect(decision).toMatchObject({ select: ongoing, clearStored: true });
    });

    it('offline, keeps the stored keys and opens an ended persisted copy only when every cached meet is over too', () => {
      const allOver = decideAfterStoredMeetLookup({ stored: 'Ended', found: ended, lookupFailed: true, meets: [meet('Old', JUNE)], now });
      expect(allOver).toMatchObject({ select: ended, clearStored: false });
      const oneLeft = decideAfterStoredMeetLookup({ stored: 'Ended', found: ended, lookupFailed: true, meets: [ongoing], now });
      expect(oneLeft).toMatchObject({ select: ongoing, clearStored: false });
    });
  });

  describe('decideBeforeAnyList', () => {
    it('opens the stored meet while no list has answered, when it is not over', () => {
      expect(decideBeforeAnyList(archived, now)).toEqual({ select: archived, persistDetails: archived, clearStored: false });
    });

    it('waits for the list when the stored meet is over or gone, since the list has the meet to open instead', () => {
      expect(decideBeforeAnyList(ended, now)).toBeNull();
      expect(decideBeforeAnyList(null, now)).toBeNull();
    });
  });

  describe('decideAfterFreshList', () => {
    const listed = { ...later, venueMapPdfUrl: null, venueMapAppleUrl: null };
    const moved = { ...listed, venue: { ...listed.venue, name: 'New Hall' } };
    const input = { freshMeets: [ongoing, moved], shown: listed, launchedFromCachedList: false, storedDetailsRaw: null };

    it('keeps an unlisted meet that was picked or looked up', () => {
      expect(decideAfterFreshList({ ...input, shown: archived })).toEqual({ kind: 'keepShownMeet' });
    });

    it('looks up a meet the launch opened from the cached list and the fresh one no longer has', () => {
      expect(decideAfterFreshList({ ...input, shown: ended, launchedFromCachedList: true })).toEqual({ kind: 'lookUpShownMeet' });
    });

    it('shows and stores the new details of a listed meet only when they changed', () => {
      expect(decideAfterFreshList({ ...input, storedDetailsRaw: JSON.stringify(listed) })).toEqual({
        kind: 'listed',
        newDetails: moved,
        persistDetails: moved,
      });
      expect(decideAfterFreshList({ ...input, shown: { ...moved }, storedDetailsRaw: JSON.stringify(moved) })).toEqual({
        kind: 'listed',
        newDetails: null,
        persistDetails: null,
      });
    });

    it('stores no details for a listed meet that had none stored', () => {
      expect(decideAfterFreshList(input)).toMatchObject({ newDetails: moved, persistDetails: null });
    });
  });

  describe('decideAfterShownMeetLookup', () => {
    it('keeps a found meet and persists its details', () => {
      const decision = decideAfterShownMeetLookup({ found: archived, freshMeets: [ongoing], now });
      expect(decision).toEqual({ select: archived, persistDetails: archived, clearStored: false });
    });

    it.each([
      ['is gone', null],
      ['has ended', ended],
    ])('forgets a meet that %s and opens the first meet that is not over', (_label, found) => {
      const decision = decideAfterShownMeetLookup({ found, freshMeets: [ended, later], now });
      expect(decision).toEqual({ select: later, persistDetails: null, clearStored: true });
    });
  });
});
