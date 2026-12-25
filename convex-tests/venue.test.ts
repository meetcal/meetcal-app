import type { Doc } from '../convex/_generated/dataModel';
import { knownVenuePart } from '../convex/lib/venue';
import { completed, details, list, packageForMeet } from '../convex/meets';
import { meetMatchOf } from '../convex/scheduleBuilderLoad';
import { answerPremiumReadsWithoutAPass, fakeDb, handlerOf } from './support/fakeDb';

answerPremiumReadsWithoutAPass();

type Row = Record<string, unknown>;

const NOW = Date.UTC(2026, 5, 1);
const VENUE_FIELDS = ['venueName', 'venueStreet', 'venueCity', 'venueState', 'venueZip'] as const satisfies readonly (keyof Doc<'meets'>)[];
const STORED_FOR_UNKNOWN = ['Unknown', 'TBD', ' tbd '];

const meet = (name: string, status: string, startDate: string, unknownField: string, word: string): Row => ({
  name,
  status,
  startDate,
  endDate: startDate,
  timeZone: 'America/New_York',
  venueName: 'Hall',
  venueStreet: '1 Main St',
  venueCity: 'Raleigh',
  venueState: 'NC',
  venueZip: '27601',
  updatedAt: 0,
  [unknownField]: word,
});

const meets = VENUE_FIELDS.flatMap((field) =>
  STORED_FOR_UNKNOWN.flatMap((word) => [
    meet(`Upcoming ${field} ${word}`, 'upcoming', '2026-06-20', field, word),
    meet(`Completed ${field} ${word}`, 'completed', '2026-05-01', field, word),
  ]),
);

function venueFieldsIn(json: string): [string, string][] {
  const found: [string, string][] = [];
  JSON.parse(json, (key: string, value: unknown) => {
    if (key.startsWith('venue_') && typeof value === 'string') found.push([key, value]);
    return value;
  });
  return found;
}

describe('a venue part Convex does not know is sent blank (#759)', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  const { db } = fakeDb({ meets });
  const answers: [string, () => Promise<string[]>][] = [
    ['meets:list', async () => [(await handlerOf<Row, { json: string }>(list)({ db }, { now: NOW })).json]],
    ['meets:completed', async () => [(await handlerOf<Row, { json: string }>(completed)({ db }, {})).json]],
    ['meets:details', async () => await Promise.all(meets.map(async ({ name }) => (await handlerOf<Row, { json: string }>(details)({ db }, { meet: name })).json))],
    ['meets:packageForMeet', async () => await Promise.all(meets.map(async ({ name }) => (await handlerOf<Row, { json: string }>(packageForMeet)({ db }, { meet: name, include: [] })).json))],
  ];

  it.each(answers)('in %s', async (_, answer) => {
    const parts = (await answer()).flatMap(venueFieldsIn);
    expect(parts.filter(([, value]) => value === '').length).toBeGreaterThanOrEqual(VENUE_FIELDS.length * STORED_FOR_UNKNOWN.length);
    expect(parts.filter(([, value]) => /^\s*(unknown|tbd)\s*$/i.test(value))).toEqual([]);
    expect(parts).toContainEqual(['venue_city', 'Raleigh']);
  });

  it("in the Schedule Builder's meet search", () => {
    const listed = (address: string) =>
      meetMatchOf({ id: '1', name: 'Open', isEvent: true, subtitle: null, address, entriesUrl: null } as never).place;
    expect(listed('Somewhere')).toBe('');
  });
});

it('keeps a real part, trimmed, even when it holds one of the words', () => {
  expect(knownVenuePart(' Unknown Barbell Club ')).toBe('Unknown Barbell Club');
  expect(knownVenuePart('')).toBe('');
});
