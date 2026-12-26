import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { upcomingEntry } from '../convex/meets';
import { buildMeet } from '../convex/views/builders';
import { UPCOMING_ENTRY_MAX_DAYS, UPCOMING_ENTRY_MEETS_MAX } from '../convex/lib/upcomingEntry';
import { meetKey } from '../convex/lib/viewKeys';
import { jsonChunks, writeView } from '../convex/lib/views';
import { fakeDb, handlerOf } from './support/fakeDb';

const NOW = Date.UTC(2026, 11, 17, 15);
const LIFTER_ID = '40001';

type Args = { name: string; lifter?: string; now: number; days?: number };

function meet(name: string, startDate: string, endDate: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    venueName: 'Hall',
    venueStreet: '1 Main St',
    venueCity: 'Baton Rouge',
    venueState: 'LA',
    venueZip: '70801',
    timeZone: 'America/Chicago',
    startDate,
    endDate,
    status: 'upcoming',
    updatedAt: 0,
    ...extra,
  };
}

function entrant(meetName: string, memberId: string, name: string, extra: Record<string, unknown> = {}) {
  return { memberId, name, age: 27, club: 'Club', gender: 'Women', weightClass: '63', entryTotal: 180, meet: meetName, adaptive: false, ...extra };
}

function seed(extra: Record<string, Record<string, unknown>[]> = {}) {
  return {
    meets: [
      meet('Christmas Meet', '2026-12-19', '2026-12-20'),
      meet('New Year Open', '2026-12-30', '2026-12-31'),
      meet('Ongoing Classic', '2026-12-16', '2026-12-18', { status: 'ongoing' }),
      meet('Spring Open', '2027-02-01', '2027-02-02'),
      meet('Stale Open', '2026-12-10', '2026-12-12'),
      meet('Placeholder Meet', '2026-12-21', '2026-12-21', { timeZone: '', venueName: '-', venueCity: '-' }),
    ],
    session_schedule: [
      { meet: 'Christmas Meet', date: '2026-12-19', sessionId: 3, startTime: '13:00:00', weighInTime: '11:00:00', platform: 'Red', weightClass: '63' },
      { meet: 'New Year Open', date: '2026-12-30', sessionId: 1, startTime: '09:00:00', weighInTime: '07:00:00', platform: 'Blue', weightClass: '63' },
      { meet: 'Ongoing Classic', date: '2026-12-18', sessionId: 2, startTime: '10:00:00', weighInTime: '08:00:00', platform: 'White', weightClass: '63' },
      { meet: 'Spring Open', date: '2027-02-01', sessionId: 1, startTime: '09:00:00', weighInTime: '07:00:00', platform: 'Red', weightClass: '63' },
    ],
    athletes: [
      entrant('Christmas Meet', '500', 'Avery  Lifter', { sessionNumber: 3, sessionPlatform: 'Red' }),
      entrant('Christmas Meet', '501', 'Someone Else', { sessionNumber: 3, sessionPlatform: 'Red' }),
      entrant('New Year Open', '1000777', 'Avery Lifter-Married', { weightClass: '69', sessionNumber: 1, sessionPlatform: 'Blue' }),
      entrant('Ongoing Classic', '888', 'Avery Maiden', { sessionNumber: 2, sessionPlatform: 'White' }),
      entrant('Spring Open', '500', 'Avery Lifter', { sessionNumber: 1, sessionPlatform: 'Red' }),
      entrant('Stale Open', '500', 'Avery Lifter'),
      entrant('Placeholder Meet', '500', 'Avery Lifter'),
    ],
    lifter_memberships: [
      { membership: '1000777', athleteId: LIFTER_ID },
      { membership: '501', athleteId: '40002' },
    ],
    lifter_names: [
      { nameKey: 'avery maiden', athleteId: LIFTER_ID },
      { nameKey: 'someone else', athleteId: '40002' },
    ],
    ...extra,
  };
}

const ask = (db: unknown, args: Args) => handlerOf<Args, { meet: string; name: string; [key: string]: unknown }[]>(upcomingEntry)({ db }, args);

async function seedWithBuiltMeets(extra: Record<string, Record<string, unknown>[]> = {}) {
  const store = fakeDb(seed(extra));
  for (const { name } of store.docs('meets')) await handlerOf(buildMeet)({ db: store.db }, { meet: name });
  return store;
}

type Store = Awaited<ReturnType<typeof seedWithBuiltMeets>>;

const makeStartListUnreadable = (store: Store, meetName: string) => writeView({ db: store.db } as never, meetKey(meetName, 'sessions'), ['["not a start-list row"]'], []);

async function dropView(store: Store, key: string) {
  for (const header of store.docs('views').filter((view) => view.key === key)) await store.db.delete(header._id);
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('meets:upcomingEntry', () => {
  it('excludes a namesake with a confirmed different holder while keeping an unmatched lot number', async () => {
    const name = 'Avery Lifter';
    const { db } = await seedWithBuiltMeets({
      lifter_memberships: [{ membership: '111111', athleteId: LIFTER_ID }, { membership: '222222', athleteId: '40002' }],
      lifter_names: [LIFTER_ID, '40002'].map((athleteId) => ({ nameKey: 'avery lifter', athleteId })),
      athletes: ['111111', '222222', '77'].map((id) => entrant('Christmas Meet', id, name)),
    });
    expect((await ask(db, { name, lifter: LIFTER_ID, now: NOW })).map((row) => row.member_id).sort()).toEqual(['111111', '77']);
    expect(await ask(db, { name, now: NOW })).toHaveLength(3);
  });

  it('finds an entry by folded name with its session, platform, weigh-in and start time', async () => {
    const entries = await ask(fakeDb(seed()).db, { name: 'avery lifter', now: NOW });
    expect(entries).toEqual([
      {
        meet: 'Christmas Meet',
        meet_id: expect.any(String),
        start_date: '2026-12-19',
        end_date: '2026-12-20',
        time_zone: 'America/Chicago',
        name: 'Avery  Lifter',
        member_id: '500',
        weight_class: '63',
        session_number: 3,
        session_platform: 'Red',
        date: '2026-12-19',
        weigh_in_time: '11:00:00',
        start_time: '13:00:00',
      },
    ]);
  });

  it('finds the lifter under a membership number they hold and under a name they were stored under, sorted by meet start', async () => {
    const entries = await ask(fakeDb(seed()).db, { name: 'Avery Lifter', lifter: LIFTER_ID, now: NOW });
    expect(entries.map((entry) => [entry.meet, entry.name, entry.member_id])).toEqual([
      ['Ongoing Classic', 'Avery Maiden', '888'],
      ['Christmas Meet', 'Avery  Lifter', '500'],
      ['New Year Open', 'Avery Lifter-Married', '1000777'],
    ]);
  });

  it('leaves out another lifter’s membership and names', async () => {
    const entries = await ask(fakeDb(seed()).db, { name: 'Nobody Here', lifter: LIFTER_ID, now: NOW });
    expect(entries.map((entry) => entry.name)).toEqual(['Avery Maiden', 'Avery Lifter-Married']);
  });

  it('answers nulls for an entrant with no session yet', async () => {
    const db = fakeDb(seed({ athletes: [entrant('Christmas Meet', '600', 'Unseated Lifter')] })).db;
    const [entry] = await ask(db, { name: 'Unseated Lifter', now: NOW });
    expect(entry).toMatchObject({ meet: 'Christmas Meet', session_number: null, session_platform: null, date: null, weigh_in_time: null, start_time: null });
  });

  it('sorts a meet’s sessionless rows after its dated ones', async () => {
    const db = fakeDb(seed({ athletes: [entrant('Christmas Meet', '600', 'Twin Name'), entrant('Christmas Meet', '601', 'Twin Name', { sessionNumber: 3, sessionPlatform: 'Red' })] })).db;
    const entries = await ask(db, { name: 'Twin Name', now: NOW });
    expect(entries.map((entry) => [entry.member_id, entry.date])).toEqual([
      ['601', '2026-12-19'],
      ['600', null],
    ]);
  });

  it('leaves out meets that start after the window, ended meets and placeholder meets', async () => {
    const entries = await ask(fakeDb(seed()).db, { name: 'Avery Lifter', now: NOW, days: 5 });
    expect(entries.map((entry) => entry.meet)).toEqual(['Christmas Meet']);
  });

  it('counts the window on the meet’s own calendar', async () => {
    const lateEvening = Date.UTC(2026, 11, 15, 3);
    jest.spyOn(Date, 'now').mockReturnValue(lateEvening);
    const entries = await ask(fakeDb(seed()).db, { name: 'Avery Lifter', now: lateEvening, days: 4 });
    expect(entries).toEqual([]);
    const nextMorning = Date.UTC(2026, 11, 15, 15);
    jest.spyOn(Date, 'now').mockReturnValue(nextMorning);
    expect((await ask(fakeDb(seed()).db, { name: 'Avery Lifter', now: nextMorning, days: 4 })).map((entry) => entry.meet)).toEqual(['Christmas Meet']);
  });

  it('keeps a meet with no time zone until its last day has ended everywhere, as its status does (#881)', async () => {
    const { db } = fakeDb(seed({ meets: [meet('Christmas Meet', '2026-12-16', '2026-12-17', { timeZone: '', status: 'ongoing' })] }));
    const meetsAt = async (now: number) => {
      jest.spyOn(Date, 'now').mockReturnValue(now);
      return (await ask(db, { name: 'Avery Lifter', now })).map((entry) => entry.meet);
    };
    expect(await meetsAt(Date.UTC(2026, 11, 17, 23))).toEqual(['Christmas Meet']);
    expect(await meetsAt(Date.UTC(2026, 11, 18, 1))).toEqual(['Christmas Meet']);
    expect(await meetsAt(Date.UTC(2026, 11, 18, 12))).toEqual([]);
  });

  it('defaults to 14 days and refuses more', async () => {
    const edges = seed({
      meets: [meet('Day Fourteen Open', '2026-12-31', '2026-12-31'), meet('Day Fifteen Open', '2027-01-01', '2027-01-01')],
      athletes: [entrant('Day Fourteen Open', '500', 'Avery Lifter'), entrant('Day Fifteen Open', '500', 'Avery Lifter')],
    });
    expect((await ask(fakeDb(edges).db, { name: 'Avery Lifter', now: NOW })).map((entry) => entry.meet)).toEqual(['Day Fourteen Open']);
    const db = fakeDb(seed()).db;
    expect((await ask(db, { name: 'Avery Lifter-Married', now: NOW })).map((entry) => entry.meet)).toEqual(['New Year Open']);
    await expect(ask(db, { name: 'Avery Lifter', now: NOW, days: 15 })).rejects.toMatchObject({ data: { status: 400, error: 'days must be a whole number from 1 to 14', max: 14 } });
    await expect(ask(db, { name: 'Avery Lifter', now: NOW, days: 0 })).rejects.toMatchObject({ data: { status: 400 } });
    await expect(ask(db, { name: 'Avery Lifter', now: NOW, days: 2.5 })).rejects.toMatchObject({ data: { status: 400 } });
  });

  it('refuses an empty name or lifter and a now that is not a whole hour', async () => {
    const db = fakeDb(seed()).db;
    await expect(ask(db, { name: '  ', now: NOW })).rejects.toMatchObject({ data: { status: 400, error: 'name is required' } });
    await expect(ask(db, { name: 'Avery Lifter', lifter: '', now: NOW })).rejects.toMatchObject({ data: { status: 400, error: 'lifter is required' } });
    await expect(ask(db, { name: 'Avery Lifter', now: NOW + 1 })).rejects.toMatchObject({ data: { status: 400 } });
  });

  it('reads a meet’s fresh start-list view instead of its roster', async () => {
    const store = fakeDb(seed());
    const viewRow = {
      member_id: '900',
      name: 'Avery Lifter',
      age: 27,
      club: 'Club',
      wso: null,
      gender: 'Female',
      weight_class: '58',
      entry_total: 170,
      adaptive: false,
      session_number: 9,
      session_platform: 'Gold',
      date: '2026-12-20',
      start_time: '15:00:00',
      weigh_in_time: '13:00:00',
    };
    await writeView({ db: store.db } as never, meetKey('Christmas Meet', 'sessions'), jsonChunks([viewRow]), []);
    const entries = await ask(store.db, { name: 'Avery Lifter', now: NOW });
    expect(entries.map((entry) => [entry.member_id, entry.session_platform, entry.start_time])).toEqual([['900', 'Gold', '15:00:00']]);
  });

  it('never opens the start list of a meet whose fresh roster keys hold none of the lifter’s names', async () => {
    const store = await seedWithBuiltMeets();
    await makeStartListUnreadable(store, 'New Year Open');
    expect((await ask(store.db, { name: 'Avery Lifter', now: NOW })).map((entry) => entry.meet)).toEqual(['Christmas Meet']);
    await expect(ask(store.db, { name: 'Avery Lifter-Married', now: NOW })).rejects.toThrow('not stored in the shape it is read in');
  });

  it('finds a membership entered under a name the fresh roster keys cannot match', async () => {
    const store = await seedWithBuiltMeets();
    const entries = await ask(store.db, { name: 'Nobody Here', lifter: LIFTER_ID, now: NOW });
    expect(entries.map((entry) => [entry.meet, entry.name, entry.member_id])).toContainEqual(['New Year Open', 'Avery Lifter-Married', '1000777']);
  });

  it('leaves out an entry whose lot number is the lifter’s membership number, and one listed with their number by mistake', async () => {
    const { db } = fakeDb(
      seed({
        athletes: [entrant('Christmas Meet', '3152', 'Someone Else'), entrant('New Year Open', '1000777', 'Someone Else')],
        lifter_memberships: [
          { membership: '3152', athleteId: LIFTER_ID },
          { membership: '1000777', athleteId: LIFTER_ID },
        ],
      }),
    );
    expect(await ask(db, { name: 'Avery Lifter', lifter: LIFTER_ID, now: NOW })).toEqual([]);
  });

  it('finds a name lifter_names holds among the fresh roster keys', async () => {
    const store = await seedWithBuiltMeets({ lifter_memberships: [] });
    const entries = await ask(store.db, { name: 'Nobody Here', lifter: LIFTER_ID, now: NOW });
    expect(entries.map((entry) => [entry.meet, entry.name])).toEqual([['Ongoing Classic', 'Avery Maiden']]);
  });

  it('finds an entrant with no session through the fresh roster keys', async () => {
    const store = await seedWithBuiltMeets({ athletes: [entrant('Christmas Meet', '600', 'Unseated Lifter')] });
    expect(await ask(store.db, { name: 'Unseated Lifter', now: NOW })).toMatchObject([{ meet: 'Christmas Meet', session_number: null, date: null }]);
  });

  it('reads the live roster while a write to the meet waits for its views, so an entrant added since is found', async () => {
    const store = await seedWithBuiltMeets();
    await store.db.insert('athletes', entrant('New Year Open', '950', 'Late Entrant'));
    await store.db.insert('view_hints', { kind: 'meet', key: 'New Year Open', seq: 0, updatedAt: NOW });
    expect((await ask(store.db, { name: 'Late Entrant', now: NOW })).map((entry) => entry.meet)).toEqual(['New Year Open']);
  });

  it('reads the start list of a meet that has one but no roster keys', async () => {
    const store = await seedWithBuiltMeets();
    await dropView(store, meetKey('Christmas Meet', 'keys'));
    expect((await ask(store.db, { name: 'Avery Lifter', now: NOW })).map((entry) => entry.meet)).toEqual(['Christmas Meet']);
  });

  it('keeps a meet already on the window’s last day in the earliest zone on earth', async () => {
    const newYear = ['2027-01-01', '2027-01-01'] as const;
    const { db } = fakeDb(
      seed({
        meets: [meet('Kiritimati Open', ...newYear, { timeZone: 'Pacific/Kiritimati' }), meet('Chicago Open', ...newYear)],
        athletes: [entrant('Kiritimati Open', '500', 'Avery Lifter'), entrant('Chicago Open', '500', 'Avery Lifter')],
      }),
    );
    expect((await ask(db, { name: 'Avery Lifter', now: NOW })).map((entry) => entry.meet)).toEqual(['Kiritimati Open']);
  });

  it('reads no meet that starts after the window anywhere on earth', async () => {
    const documentsRead = async (laterMeets: number) => {
      const { meets, ...rest } = seed();
      const later = Array.from({ length: laterMeets }, (_, i) => meet(`Later ${i}`, '2027-01-02', '2027-01-02'));
      const store = fakeDb({ ...rest, meets: [...meets, ...later] });
      await ask(store.db, { name: 'Avery Lifter', now: NOW });
      return store.reads.count;
    };
    expect(await documentsRead(30)).toBe(await documentsRead(0));
  });

  it(`fails loudly past ${UPCOMING_ENTRY_MEETS_MAX} meets in the window rather than answer part of it`, async () => {
    const many = Array.from({ length: UPCOMING_ENTRY_MEETS_MAX + 1 }, (_, i) => meet(`Crowded ${i}`, '2026-12-19', '2026-12-19'));
    await expect(ask(fakeDb({ meets: many }).db, { name: 'Avery Lifter', now: NOW })).rejects.toThrow(`more than ${UPCOMING_ENTRY_MEETS_MAX} meets`);
  });

  it('accepts the window shipped Siri builds send (`upcomingEntryDays` in `plugins/ios-app-intents/MeetCalAPI.swift`)', () => {
    const swift = readFileSync(join(__dirname, '..', 'plugins', 'ios-app-intents', 'MeetCalAPI.swift'), 'utf8');
    const siriDays = Number(/static let upcomingEntryDays = (\d+)/.exec(swift)?.[1]);
    expect(siriDays).toBeGreaterThan(0);
    expect(siriDays).toBeLessThanOrEqual(UPCOMING_ENTRY_MAX_DAYS);
  });
});
