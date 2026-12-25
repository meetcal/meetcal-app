import * as fc from 'fast-check';

import { syncUsamwEvents } from '../convex/ingest';
import { isoDaysAfter } from '../convex/lib/dates';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';

type Event = { name: string; startDate: string; endDate: string; venueName: string; venueCity: string; venueState: string; timeZone: string };
type SyncResult = { inserted: string[]; updated: string[] };

const TITLE = 'River City Masters';
const FINISHED_DAY = '2027-04-10';
const YEAR_DAYS = 364;
const SMALL_MOVE_DAYS = 45;
const MONTHS_DAYS = 150;
const FAR_MOVE_DAYS = 200;
const sync = handlerOf<{ events: Event[] }, SyncResult>(syncUsamwEvents);

const listed = (startDate: string): Event => ({
  name: TITLE,
  startDate,
  endDate: isoDaysAfter(startDate, 1),
  venueName: 'Arena',
  venueCity: 'Reno',
  venueState: 'NV',
  timeZone: 'America/Los_Angeles',
});

const moveArb = fc.integer({ min: -SMALL_MOVE_DAYS, max: SMALL_MOVE_DAYS });
const editionArb = fc.record({ firstMove: moveArb, thenMove: moveArb, listedAtFirst: fc.boolean(), firstPlace: fc.nat(), thenPlace: fc.nat() });

const pageArb = fc.record({
  storedTitle: fc.constantFrom(TITLE, TITLE.toUpperCase()),
  finishedListed: fc.boolean(),
  finishedPlace: fc.nat(),
  editions: fc.array(editionArb, { minLength: 1, maxLength: 4 }),
  farMove: fc.record({ year: fc.nat({ max: 3 }), days: fc.oneof(fc.integer({ min: -FAR_MOVE_DAYS, max: -MONTHS_DAYS }), fc.integer({ min: MONTHS_DAYS, max: FAR_MOVE_DAYS })) }),
});

const inPlace = (placed: { place: number; date: string }[]) => placed.toSorted((a, b) => a.place - b.place).map(({ date }) => listed(date));

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 4, 1, 16));
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('syncing yearly editions of one title', () => {
  it('holds one row for each, whatever order the page lists them in, when they move by weeks and one by months', async () => {
    await fc.assert(
      fc.asyncProperty(pageArb, async ({ storedTitle, finishedListed, finishedPlace, editions, farMove }) => {
        const finished = { ...listed(FINISHED_DAY), name: storedTitle, venueStreet: '1 Main St', venueZip: '89501', status: 'completed', federation: 'USAMW', updatedAt: 1 };
        const { ctx, rows } = fakeMutationCtx({ meets: [finished] });
        const finishedEntry = finishedListed ? [{ place: finishedPlace, date: FINISHED_DAY }] : [];
        const dayOf = (year: number, move: number) => isoDaysAfter(FINISHED_DAY, (year + 1) * YEAR_DAYS + move);
        const first = editions.flatMap((e, year) => (e.listedAtFirst ? [{ place: e.firstPlace, date: dayOf(year, e.firstMove) }] : []));
        const then = editions.map((e, year) => ({ place: e.thenPlace, date: dayOf(year, e.listedAtFirst && year === farMove.year ? farMove.days : e.thenMove) }));

        await sync(ctx, { events: inPlace([...finishedEntry, ...first]) });
        const events = inPlace([...finishedEntry, ...then]);
        await sync(ctx, { events });

        const stored = rows('meets');
        expect(stored.map((meet) => meet.startDate).toSorted()).toEqual([FINISHED_DAY, ...then.map(({ date }) => date)].toSorted());
        expect(new Set(stored.map((meet) => meet.name)).size).toBe(stored.length);
        expect(stored).toContainEqual(expect.objectContaining(finished));
        expect(await sync(ctx, { events })).toMatchObject({ inserted: [], updated: [] });
      }),
    );
  });
});
