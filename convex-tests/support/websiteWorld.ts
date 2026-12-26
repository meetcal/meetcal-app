import { sha256Hex } from '../../convex/lib/tokens';
import type { BuilderEdit, BuilderOptions } from '../../convex/lib/scheduleBuilderOptions';
import { defaultBuilderOptions } from '../../convex/lib/scheduleBuilderOptions';
import { builderMeet } from './scheduleBuilder';

type Row = Record<string, unknown>;

const PUBLISHED = '2026 Wire Fixture Builder Open';
const UNSCHEDULED = '2026 Wire Fixture Builder Classic';
const SCRAPED = '2026 Wire Fixture Builder Invitational';
const SPORT80_ID = '15084';

const publishedMeet = builderMeet({ name: PUBLISHED, startDate: '2026-11-14', endDate: '2026-11-15', timeZone: 'America/New_York', sourceId: SPORT80_ID });
const unscheduledMeet = builderMeet({ name: UNSCHEDULED, startDate: '2026-12-05', endDate: '2026-12-05', sourceId: undefined });
const scrapedMeet = builderMeet({ name: SCRAPED, startDate: '2026-11-14', endDate: '2026-11-14', sourceId: undefined });

function entrant(memberId: string, name: string, meet: string, gender: 'Women' | 'Men', weightClass: string, entryTotal: number, extra: Row = {}): Row {
  return { memberId, name, age: 27, club: 'Wire Fixture Barbell', gender, weightClass, entryTotal, meet, ...extra };
}

const seated = (row: Row, sessionNumber: number, sessionPlatform: string): Row => ({ ...row, adaptive: false, sessionNumber, sessionPlatform });

const listed = [
  entrant('200001', 'Ana Builder', PUBLISHED, 'Women', '58', 150),
  entrant('200002', 'Bea Builder', PUBLISHED, 'Women', '69', 180),
  entrant('200003', 'Cal Builder', PUBLISHED, 'Men', '79', 240),
];
const withdrawn = entrant('200004', 'Dee Builder', PUBLISHED, 'Women', '58', 145);
const newcomer = entrant('200005', 'Eve Builder', PUBLISHED, 'Women', '58', 155);
const [ana = {}, bea = {}, cal = {}] = listed;

const session = (sessionId: number, platform: string, weightClass: string, startTime: string, weighInTime: string): Row => ({
  meet: PUBLISHED,
  date: '2026-11-14',
  sessionId,
  startTime,
  weighInTime,
  platform,
  weightClass,
});

const EDITS: BuilderEdit[] = [
  { kind: 'moveAthlete', athlete: '200001|ana builder', fromSession: 1, fromPlatform: 'Red', occurrence: 0, toSession: 1, toPlatform: 'Blue' },
  { kind: 'moveAthlete', athlete: '200001|ana builder', toSession: 1, toPlatform: 'Red' },
  { kind: 'moveClass', fromSession: 1, fromPlatform: 'Red', weightClass: '58', toSession: 1, toPlatform: 'Blue' },
  { kind: 'swapSessions', session: 1, withSession: 2 },
  { kind: 'setSessionTime', session: 1, date: '2026-11-14', startTime: '10:00' },
  { kind: 'addAthlete', athlete: '200005|eve builder', toSession: 1, toPlatform: 'Red' },
  { kind: 'removeAthlete', athlete: '200004|dee builder', fromSession: 1, fromPlatform: 'Red', occurrence: 0 },
];

const options = (platforms: string[]): BuilderOptions => ({ ...defaultBuilderOptions(publishedMeet), platforms });

export async function websiteSeed(user: string, now: number): Promise<Record<string, Row[]>> {
  const published = options(['Red', 'Blue']);
  return {
    meets: [publishedMeet, unscheduledMeet, scrapedMeet],
    session_schedule: [
      session(1, 'Red', '58', '09:00:00', '07:00:00'),
      session(1, 'Blue', '69', '09:30:00', '07:30:00'),
      session(2, 'Red', '79', '13:00:00', '11:00:00'),
      session(2, 'Red', '88', '13:30:00', '11:30:00'),
      { ...session(1, 'Red', '63', '09:00:00', '07:00:00'), meet: SCRAPED },
    ],
    athletes: [
      seated(ana, 1, 'Red'),
      seated(withdrawn, 1, 'Red'),
      seated(bea, 1, 'Blue'),
      seated(cal, 2, 'Red'),
      { ...entrant('200006', 'Fay Builder', UNSCHEDULED, 'Women', '63', 170), adaptive: false },
      seated(entrant('200008', 'Hal Builder', SCRAPED, 'Women', '63', 165), 1, 'Red'),
      { ...entrant('200007', 'Gus Builder', UNSCHEDULED, 'Men', '88', 260), adaptive: false },
    ],
    sport80_entrants: [...listed, newcomer],
    sport80_entrant_checks: [{ meet: PUBLISHED, checkedAt: now - 60_000, count: 4 }],
    schedule_revisions: [{ meet: PUBLISHED, revision: 3, options: published, edits: EDITS, base: 'published', baseVersion: '2' }, { meet: SCRAPED, revision: 1 }],
    schedule_drafts: [
      { userId: user, meet: PUBLISHED, options: published, edits: EDITS, base: 'published', baseVersion: '3', updatedAt: now - 60_000 },
      { userId: user, meet: UNSCHEDULED, options: defaultBuilderOptions(unscheduledMeet), edits: [], updatedAt: now - 120_000 },
    ],
    schedule_publications: [
      { meet: PUBLISHED, userId: user, options: published, edits: [], base: 'published', status: 'live', createdAt: now - 180_000, decidedAt: now - 180_000 },
      { meet: PUBLISHED, userId: user, options: published, edits: [], base: 'published', status: 'pending', createdAt: now - 60_000 },
    ],
    meet_organizers: [{ meet: UNSCHEDULED, userId: user, approvedAt: now - 60_000 }],
    schedule_builder_loads: [{ eventId: SPORT80_ID, meet: PUBLISHED, loadedAt: now - 60_000 }],
    device_logins: [{ deviceCodeHash: 'fixture', userCode: 'WXYZBCDF', deviceName: 'Fixture Laptop', status: 'pending', createdAt: now - 60_000, expiresAt: now + 60_000 }],
    connector_grants: [
      {
        key: await sha256Hex('fixture-request'),
        clientId: 'connector_clients:fixture',
        name: 'Fixture App',
        redirect: 'https://example.com/callback',
        challenge: '',
        state: 'fixture-state',
        stage: 'pending',
        expiresAt: now + 60_000,
      },
      { key: 'fixture-active', clientId: 'connector_clients:fixture', name: 'Fixture App', redirect: '', challenge: '', state: '', stage: 'active', userId: user, expiresAt: now + 60_000 },
    ],
    api_tokens: [{ tokenId: 'tok_fixture_cli', userId: user, client: 'cli', createdAt: now - 60_000, expiresAt: now + 86_400_000 }],
  };
}

export const SPORT80_LISTING = {
  total: 2,
  data: [
    {
      id: SPORT80_ID,
      is_event: true,
      name: PUBLISHED,
      subtitle: '11/14/2026 - 11/15/2026',
      address: 'Gym, 1 Main St, Austin, Texas, United States of America, 78701',
      actions: [{ url: `https://usaweightlifting.sport80.com/public/events/${SPORT80_ID}/entries/19000?bl=`, text: 'Entry List' }],
    },
    { id: '15090', is_event: true, name: '2027 Wire Fixture Builder Cup', subtitle: 'TBD', address: null, actions: [] },
  ],
};
