import * as Effect from 'effect/Effect';

import type { LiftResult, Platform } from '@/data/types/athletes';
import { MeetName } from '@/data/types/meet';
import { joined, type Flights } from '@/lib/data/flights';
import { removeStored, storedText, storeText } from '@/lib/device-storage';
import type { Schedule } from '@/types/schedule';
import { meetCalendarDateAnchor } from '@/utils/dateTime';

const DEV_MOCK_MEET_KEY = '@dev_mock_meet';

type MockedMeet = { meet: string | null };

let known: MockedMeet | null = null;
const reads: Flights<string | null, never> = new Map();

const mockedMeet = Effect.suspend(() =>
  known
    ? Effect.succeed(known.meet)
    : joined(reads, DEV_MOCK_MEET_KEY, storedText(DEV_MOCK_MEET_KEY).pipe(Effect.catch(() => Effect.succeed(null)))).pipe(
        Effect.map((stored) => {
          known ??= { meet: stored };
          return known.meet;
        }),
      ),
);

const remembering = (meet: string | null) =>
  Effect.sync(() => {
    known = { meet };
  });

export const isMockedMeet = (meet: MeetName): Effect.Effect<boolean> =>
  __DEV__ ? mockedMeet.pipe(Effect.map((mocked) => mocked === meet)) : Effect.succeed(false);

export const mockMeetEnabled = (meet: MeetName) =>
  __DEV__ ? remembering(meet).pipe(Effect.andThen(storeText(DEV_MOCK_MEET_KEY, meet))) : Effect.void;

export const mockMeetDisabled = __DEV__
  ? remembering(null).pipe(Effect.andThen(removeStored(DEV_MOCK_MEET_KEY)))
  : Effect.void;

const SESSION_TIMES: { start: string; weighIn: string }[] = [
  { start: '9:00 AM', weighIn: '7:00 AM' },
  { start: '12:00 PM', weighIn: '10:00 AM' },
  { start: '3:00 PM', weighIn: '1:00 PM' },
];

const PLATFORMS: Platform[] = ['Red', 'Blue'];

type NonEmptyList = readonly [string, ...string[]];

function cyclicPick(items: NonEmptyList, seed: number): string {
  return items[seed % items.length] ?? items[0];
}

const WOMEN_CLASSES: NonEmptyList = ['48kg', '53kg', '58kg', '63kg', '69kg', '77kg', '86kg', '86+kg'];
const MEN_CLASSES: NonEmptyList = ['60kg', '65kg', '71kg', '79kg', '88kg', '94kg', '110kg', '110+kg'];

const FIRST_NAMES = [
  'Alex', 'Jordan', 'Taylor', 'Morgan', 'Casey', 'Riley', 'Quinn', 'Avery',
  'Dakota', 'Reese', 'Skyler', 'Emerson', 'Rowan', 'Sage', 'Finley', 'Harper',
];
const LAST_NAMES = [
  'Stone', 'Rivera', 'Chen', 'Novak', 'Okafor', 'Silva', 'Kowalski', 'Haddad',
  'Bergman', 'Ito', 'Marsh', 'Delgado', 'Frey', 'Lund', 'Pratt', 'Vance',
];
const CLUBS: NonEmptyList = [
  'Iron Path Barbell', 'Northside Weightlifting', 'Anvil Athletics',
  'Summit Strength', 'Riverbend Barbell', 'Test Club WL',
];
const WSOS = ['Minnesota', 'Ohio', 'Texas-Oklahoma', 'Carolina', 'Pacific Northwest'];

function toDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function displayDate(fullDate: string): string {
  const anchor = meetCalendarDateAnchor(fullDate);
  if (!anchor) return fullDate;
  return anchor.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function getMockSchedule(_meet: MeetName): Schedule {
  const schedule: Schedule = [];
  let sessionNumber = 0;
  for (let dayIndex = 0; dayIndex < 3; dayIndex++) {
    const date = new Date();
    date.setDate(date.getDate() + dayIndex);
    const fullDate = toDateString(date);
    schedule.push({
      date: displayDate(fullDate),
      fullDate,
      sessions: SESSION_TIMES.map((times) => {
        sessionNumber += 1;
        return {
          id: String(sessionNumber),
          number: sessionNumber,
          startTime: times.start,
          weighInTime: times.weighIn,
          platforms: PLATFORMS.map((platform, platformIndex) => ({
            platform,
            weightClass:
              platform === 'Red'
                ? cyclicPick(WOMEN_CLASSES, sessionNumber + platformIndex)
                : cyclicPick(MEN_CLASSES, sessionNumber + platformIndex),
          })),
        };
      }),
    });
  }
  return schedule;
}

const ATHLETES_PER_PLATFORM = 8;

export function getMockAthletesWithSession(
  meet: MeetName,
  sessionNumber?: number,
  platform?: string,
): LiftResult[] {
  const schedule = getMockSchedule(meet);
  const athletes: LiftResult[] = [];

  schedule.forEach((day) => {
    day.sessions.forEach((session) => {
      session.platforms.forEach((sessionPlatform) => {
        const isWomen = sessionPlatform.platform === 'Red';
        for (let i = 0; i < ATHLETES_PER_PLATFORM; i++) {
          const seed = session.number * 31 + (isWomen ? 0 : 500) + i;
          const name = `${FIRST_NAMES[seed % FIRST_NAMES.length]} ${
            LAST_NAMES[(seed + i) % LAST_NAMES.length]
          }`;
          athletes.push({
            memberId: `mock-${session.number}-${sessionPlatform.platform}-${i}`,
            name,
            age: 18 + (seed % 22),
            club: cyclicPick(CLUBS, seed),
            wso: WSOS[seed % WSOS.length],
            gender: isWomen ? 'F' : 'M',
            weightClass: sessionPlatform.weightClass,
            entryTotal: (isWomen ? 120 : 200) + (seed % 12) * 7,
            adaptive: false,
            session: {
              number: session.number,
              platform: sessionPlatform.platform,
              date: day.fullDate,
              startTime: session.startTime,
              weighInTime: session.weighInTime,
              displayDate: day.date,
            },
          });
        }
      });
    });
  });

  return athletes.filter(
    (athlete) =>
      (sessionNumber == null || athlete.session?.number === sessionNumber) &&
      (platform == null || athlete.session?.platform === platform),
  );
}
