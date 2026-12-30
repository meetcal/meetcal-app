import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getFunctionName } from 'convex/server';
import * as accessPass from '../convex/accessPass';
import * as ageGroups from '../convex/ageGroups';
import * as apiTokens from '../convex/apiTokens';
import * as connectors from '../convex/connectors';
import * as deviceLogin from '../convex/deviceLogin';
import * as emailSubscriptions from '../convex/emailSubscriptions';
import * as entitlements from '../convex/entitlements';
import { PREMIUM_ACTIONS, PREMIUM_FUNCTIONS } from '../convex/lib/access';
import { directoryText } from '../convex/lib/directory';
import { isRecord } from '../convex/lib/json';
import { sha256Hex } from '../convex/lib/tokens';
import { compareBytes } from '../convex/lib/sort';
import { MEET_NAMES_VIEW, RESULT_NAMES_VIEW } from '../convex/lib/viewKeys';
import { jsonChunks, textChunks, writeView } from '../convex/lib/views';
import * as groupResults from '../convex/groupResults';
import * as meetSubmissions from '../convex/meetSubmissions';
import * as meets from '../convex/meets';
import * as policyAcceptances from '../convex/policyAcceptances';
import * as reference from '../convex/reference';
import * as results from '../convex/results';
import * as scheduleBuilder from '../convex/scheduleBuilder';
import * as scheduleBuilderLoad from '../convex/scheduleBuilderLoad';
import * as schedulePublications from '../convex/schedulePublications';
import { fetchJson } from '../convex/scrapers/lib/http';
import * as system from '../convex/system';
import * as users from '../convex/users';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { SPORT80_LISTING, websiteSeed } from './support/websiteWorld';
import { asksForHiddenFederations, readWireFixture, WIRE_FIXTURE_DIR, wireFixtureFile, type WireEncoding } from './wireFixture';

jest.mock('../convex/scrapers/lib/http', () => ({ ...jest.requireActual<object>('../convex/scrapers/lib/http'), fetchJson: jest.fn() }));
const fetchJsonMock = jest.mocked(fetchJson);

const NOW = Date.UTC(2026, 9, 1, 12);
const PASS = 'fixture-pass';
const USER = 'user_fixture';
const MADE_UP_TOKEN = 'made-up.siri.token';
const MADE_UP_TOKEN_ID = '00000000-0000-4000-8000-000000000001';
const CLERK_IDENTITY = { subject: USER, issuer: 'https://clerk.example.com' };

jest.mock('../convex/lib/jwt', () => ({
  ...jest.requireActual<object>('../convex/lib/jwt'),
  parseSigningJwk: () => ({}),
  signJwt: async () => MADE_UP_TOKEN,
}));

const MODULES: Record<string, Record<string, unknown>> = {
  accessPass,
  ageGroups,
  apiTokens,
  connectors,
  deviceLogin,
  emailSubscriptions,
  entitlements,
  groupResults,
  meetSubmissions,
  meets,
  policyAcceptances,
  reference,
  results,
  scheduleBuilder,
  scheduleBuilderLoad,
  schedulePublications,
  system,
  users,
};

type Kind = 'query' | 'mutation' | 'action';

const RECORDED_FUNCTIONS: Record<string, Kind> = {
  'accessPass:pass': 'query',
  'ageGroups:mine': 'query',
  'ageGroups:record': 'mutation',
  'apiTokens:issue': 'action',
  'apiTokens:revoke': 'mutation',
  'deviceLogin:poll': 'action',
  'deviceLogin:start': 'action',
  'emailSubscriptions:known': 'action',
  'entitlements:refresh': 'action',
  'meetSubmissions:generateUploadUrl': 'mutation',
  'meetSubmissions:submit': 'mutation',
  'meets:athletes': 'query',
  'meets:athletesSessions': 'query',
  'meets:attendance': 'query',
  'meets:completed': 'query',
  'meets:details': 'query',
  'meets:list': 'query',
  'meets:namesMatching': 'query',
  'meets:namesPage': 'query',
  'meets:packageForMeet': 'query',
  'meets:schedule': 'query',
  'meets:upcomingEntry': 'query',
  'policyAcceptances:isDue': 'query',
  'policyAcceptances:record': 'mutation',
  'reference:adaptiveRecords': 'query',
  'reference:clubAthletes': 'query',
  'reference:clubMeetStats': 'query',
  'reference:clubMeets': 'query',
  'reference:clubs': 'query',
  'reference:intlRankings': 'query',
  'reference:nationalRankings': 'query',
  'reference:nationalRankingsByYear': 'query',
  'reference:qualifyingTotalCategories': 'query',
  'reference:qualifyingTotals': 'query',
  'reference:recordCategories': 'query',
  'reference:records': 'query',
  'reference:registrationWsos': 'query',
  'reference:standards': 'query',
  'reference:wsoAgeGroups': 'query',
  'reference:wsoAthletes': 'query',
  'reference:wsoList': 'query',
  'reference:wsoMeetStats': 'query',
  'reference:wsoRecords': 'query',
  'results:bests': 'query',
  'results:byMeet': 'query',
  'results:athlete': 'query',
  'results:byNames': 'query',
  'results:groupMedals': 'query',
  'results:groupYears': 'action',
  'results:leaderboard': 'action',
  'results:meetSummaries': 'query',
  'results:recent': 'query',
  'results:search': 'query',
  'results:wrapped': 'query',
  'results:wsoElite': 'action',
  'system:ping': 'query',
  'system:serverTime': 'mutation',
  'users:deleteSavedSession': 'mutation',
  'users:deleteSavedSessions': 'mutation',
  'users:preferences': 'query',
  'users:putSavedSession': 'mutation',
  'users:savedSessions': 'query',
  'users:setAutoUnsave': 'mutation',
};

const WEBSITE_FUNCTIONS: Record<string, Kind> = {
  'apiTokens:revokeAllCli': 'mutation',
  'connectors:decide': 'mutation',
  'connectors:describe': 'query',
  'connectors:revoke': 'mutation',
  'deviceLogin:approve': 'mutation',
  'deviceLogin:deny': 'mutation',
  'deviceLogin:describe': 'query',
  'scheduleBuilder:defaults': 'query',
  'scheduleBuilder:deleteDraft': 'mutation',
  'scheduleBuilder:draft': 'query',
  'scheduleBuilder:drafts': 'query',
  'scheduleBuilder:exportFile': 'query',
  'scheduleBuilder:preview': 'query',
  'scheduleBuilder:saveDraft': 'mutation',
  'scheduleBuilderLoad:load': 'action',
  'scheduleBuilderLoad:search': 'action',
  'schedulePublications:publications': 'query',
  'schedulePublications:publish': 'mutation',
};

const HELD_FUNCTIONS: Record<string, Kind> = { ...RECORDED_FUNCTIONS, ...WEBSITE_FUNCTIONS };

const UPCOMING = '2026 Wire Fixture Open';
const ONGOING = '2026 Wire Fixture Games';
const COMPLETED = '2026 Wire Fixture Classic';
const YEARLY = 'Wire Fixture Yearly Open';
const CLUB = 'Wire Fixture Barbell';
const ONGOING_CLUB = 'Wire Fixture Games Club';
const WSO = 'Carolina';
const SAVED_SESSION_ID = 'fixture-session-1-red';

function meet(name: string, status: 'upcoming' | 'ongoing' | 'completed', startDate: string, endDate: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    venueName: 'Fixture Hall',
    venueStreet: '1 Fixture Way',
    venueCity: 'Raleigh',
    venueState: 'NC',
    venueZip: '27601',
    timeZone: 'America/New_York',
    startDate,
    endDate,
    status,
    updatedAt: 0,
    ...extra,
  };
}

function registration(memberId: string, name: string, meetName: string, extra: Record<string, unknown> = {}) {
  return {
    memberId,
    name,
    age: 27,
    club: CLUB,
    gender: 'Women',
    weightClass: '63',
    entryTotal: 180,
    meet: meetName,
    adaptive: false,
    ...extra,
  };
}

function result(name: string, date: string, meetName: string, extra: Record<string, unknown> = {}) {
  return {
    eventId: `${meetName}|${date}`,
    meet: meetName,
    date,
    name,
    nameKey: name.toLowerCase(),
    age: "Open Women's 63kg",
    bodyWeight: 63.4,
    snatch1: 78,
    snatch2: -82,
    snatch3: 82,
    snatchBest: 82,
    cj1: 98,
    cj2: 102,
    cj3: -105,
    cjBest: 102,
    total: 184,
    adaptive: false,
    federation: 'USAW',
    ...extra,
  };
}

const LIFTER = 'Avery Fixture';
const SECOND_LIFTER = 'Blake Fixture';
const UNSEATED = 'Casey Fixture';
const BOMBED = 'Drew Fixture';
const PROLIFIC = 'Tess Toomany';
const TWIN = 'Jordan Twin';
const LIFTER_ID = '30001';
const BRITISH_LIFTER = 'Rhys Fixture';
const BRITISH_LIFTER_ID = 'bwl-150';
const BRITISH_MEET = '2026 Wire Fixture British Open';
const CANADIAN_MEET = '2026 Wire Fixture Canadian Open';
const CANADIAN_LIFTER = 'Maude Fixture';
const PROLIFIC_ROWS = 601;
const NARROW_NAMES = Array.from({ length: 100 }, (_, i) => `Narrow Name ${String(i).padStart(3, '0')}`);

function seed() {
  return {
    access_passes: [{ current: PASS, previous: null, rotatedAt: NOW - 60_000 }],
    entitlements: [{ userId: USER, active: true, expiresAt: null, productId: 'meetcal_annual' }],
    entitlement_syncs: [{ userId: USER, syncedAt: NOW - 60_000, refreshRequestedAt: NOW - 1_000 }],
    api_tokens: [{ tokenId: 'tok_fixture', userId: USER, client: 'siri', createdAt: NOW - 60_000, expiresAt: NOW + 86_400_000 }],
    meets: [
      meet(UPCOMING, 'upcoming', '2026-11-14', '2026-11-15', {
        federation: 'USAW',
        venueMapPdfUrl: 'https://example.com/fixture-map.pdf',
        venueMapAppleUrl: 'https://maps.apple.com/?q=Fixture+Hall',
      }),
      meet(ONGOING, 'ongoing', '2026-09-30', '2026-10-02', { venueStreet: 'TBD', venueCity: 'Unknown', venueState: 'Unknown', venueZip: 'TBD' }),
      meet(COMPLETED, 'completed', '2026-03-07', '2026-03-08', { federation: 'USAW' }),
    ],
    session_schedule: [
      { meet: UPCOMING, date: '2026-11-14', sessionId: 1, startTime: '09:00:00', weighInTime: '07:00:00', platform: 'Red', weightClass: '63' },
      { meet: UPCOMING, date: '2026-11-14', sessionId: 2, startTime: '13:00:00', weighInTime: '11:00:00', platform: 'Blue', weightClass: '69' },
      { meet: ONGOING, date: '2026-10-02', sessionId: 4, startTime: '10:00:00', weighInTime: '08:00:00', platform: 'Gold', weightClass: '63' },
    ],
    athletes: [
      registration('100001', LIFTER, UPCOMING, { wso: WSO, sessionNumber: 1, sessionPlatform: 'Red' }),
      registration('100002', SECOND_LIFTER, UPCOMING, { weightClass: '69', entryTotal: 200, sessionNumber: 2, sessionPlatform: 'Blue', adaptive: true }),
      registration('100003', UNSEATED, UPCOMING, { gender: 'Men', weightClass: '88', entryTotal: 260, age: 31 }),
      registration('100001', LIFTER, COMPLETED, { wso: WSO }),
      registration('100001', LIFTER, ONGOING, { club: ONGOING_CLUB, sessionNumber: 4, sessionPlatform: 'Gold' }),
      registration('100003', UNSEATED, ONGOING, { club: ONGOING_CLUB, gender: 'Men', weightClass: '88', entryTotal: 260, age: 31 }),
      registration('100002', SECOND_LIFTER, COMPLETED, { wso: WSO, weightClass: '69', entryTotal: 200 }),
      registration('100004', BOMBED, COMPLETED, { entryTotal: 170 }),
    ],
    lifters: [
      { athleteId: LIFTER_ID, name: LIFTER, nameKey: LIFTER.toLowerCase(), gender: 'Women', birthYear: 1999, club: CLUB, wso: WSO, seenAt: '2026-03-07' },
      { athleteId: '30002', name: TWIN, nameKey: TWIN.toLowerCase(), gender: 'Men', birthYear: 1960, wso: WSO, seenAt: '2025-06-01' },
      { athleteId: '30003', name: TWIN, nameKey: TWIN.toLowerCase(), gender: 'Men', birthYear: 2010, club: CLUB, seenAt: '2026-02-01' },
      { athleteId: BRITISH_LIFTER_ID, name: BRITISH_LIFTER, nameKey: BRITISH_LIFTER.toLowerCase(), gender: 'Men', birthYear: 2001, club: 'Fixture Lifting Club', wso: 'England', seenAt: '2026-05-02' },
    ],
    lifter_memberships: [
      { membership: '100001', athleteId: LIFTER_ID },
      { membership: '100005', athleteId: '30002' },
      { membership: '100006', athleteId: '30003' },
      { membership: 'bwl-5150', athleteId: BRITISH_LIFTER_ID },
    ],
    lifter_names: [
      { nameKey: LIFTER.toLowerCase(), athleteId: LIFTER_ID },
      { nameKey: TWIN.toLowerCase(), athleteId: '30002' },
      { nameKey: TWIN.toLowerCase(), athleteId: '30003' },
      { nameKey: BRITISH_LIFTER.toLowerCase(), athleteId: BRITISH_LIFTER_ID },
    ],
    lifting_results: [
      result(TWIN, '2025-06-01', 'Masters Twin Open', { age: "Men's Masters (65-69) 88kg", lifterId: '30002', lifterMatch: 'history' }),
      result(TWIN, '2026-02-01', 'Youth Twin Open', { age: "Men's 16-17 Age Group 79kg", total: 150, snatch1: 60, snatch2: -64, snatch3: 66, snatchBest: 66, cj1: 80, cj2: 84, cj3: -88, cjBest: 84, lifterId: '30003', lifterMatch: 'history' }),
      result(TWIN, '2024-01-01', 'Unclaimed Twin Open'),
      result(LIFTER, '2026-03-07', COMPLETED, { legacyId: 9001, lifterId: LIFTER_ID, lifterMatch: 'history' }),
      result(SECOND_LIFTER, '2026-03-08', COMPLETED, {
        age: "Open Women's 69kg",
        bodyWeight: undefined,
        snatch3: undefined,
        cj3: undefined,
        snatch1: 85,
        snatch2: 88,
        snatchBest: 88,
        cj1: 108,
        cj2: 112,
        cjBest: 112,
        total: 200,
        adaptive: true,
      }),
      result(BOMBED, '2026-03-07', COMPLETED, {
        bodyWeight: 62.1,
        snatch1: 70,
        snatch2: -75,
        snatch3: -75,
        snatchBest: 70,
        cj1: -90,
        cj2: -90,
        cj3: -90,
        cjBest: 0,
        total: 0,
      }),
      result('Yearly Fixture', '2024-05-04', YEARLY, { age: 'Exhibition' }),
      result('Yearly Fixture', '2025-05-03', YEARLY, { age: 'Exhibition' }),
      result(LIFTER, '2025-11-01', '2025 Wire Fixture Fall Open', { legacyId: 8001, snatchBest: 80, total: 182, snatch3: -84, lifterId: LIFTER_ID, lifterMatch: 'history' }),
      result(BRITISH_LIFTER, '2026-05-02', BRITISH_MEET, {
        eventId: 'bwl-1049',
        federation: 'BWL',
        age: "Men's Senior 94Kg",
        bodyWeight: 92.8,
        snatch1: 122,
        snatch2: -127,
        snatch3: 130,
        snatchBest: 130,
        cj1: 150,
        cj2: 155,
        cj3: 160,
        cjBest: 160,
        total: 290,
        lifterId: BRITISH_LIFTER_ID,
        lifterMatch: 'history',
      }),
      result(CANADIAN_LIFTER, '2026-06-13', CANADIAN_MEET, {
        eventId: 'wch-20260613-0a1b2c3d',
        federation: 'WCH',
        age: "Senior Men's 94kg",
        bodyWeight: 93.1,
        snatch1: 125,
        snatch2: 129,
        snatch3: -132,
        snatchBest: 129,
        cj1: 155,
        cj2: -161,
        cj3: 161,
        cjBest: 161,
        total: 290,
      }),
      ...Array.from({ length: PROLIFIC_ROWS }, (_, i) =>
        result(PROLIFIC, `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, `Toomany Meet ${i}`),
      ),
      ...NARROW_NAMES.map((name) => result(name, '2019-05-04', 'Toomany Meet 0', { total: 0 })),
    ],
    records: [
      {
        recordType: 'USAW',
        ageCategory: 'Senior',
        gender: 'Women',
        weightClass: '64kg',
        snatchRecord: 112,
        cjRecord: 140,
        totalRecord: 250,
        snatchBy: { name: 'Record Holder One', date: '2024-06-01', location: 'Fixture City' },
        cjBy: { name: 'Record Holder Two' },
      },
      { recordType: 'USAW', ageCategory: 'Senior', gender: 'Women', weightClass: '71kg', totalRecord: 260 },
      {
        recordType: 'USAW', ageCategory: 'Senior', gender: 'Men', weightClass: '94kg',
        snatchRecord: 165, cjRecord: 201, totalRecord: 366,
        cjBy: { name: 'Record Holder Three', date: '2026-01-04' },
        totalBy: { name: 'Record Holder Three', location: 'Fixture City' },
      },
      {
        recordType: 'USAW', ageCategory: 'Senior', gender: 'Men', weightClass: '88+kg',
        snatchRecord: 158, cjRecord: 195, totalRecord: 353,
        cjBy: { name: 'Record Holder Four', date: '2025-11-08', location: 'Fixture City' },
        totalBy: { name: 'Record Holder Four', date: '2025-11-08' },
      },
      { recordType: 'BWL', ageCategory: 'Senior', gender: 'Men', weightClass: '94kg', snatchRecord: 160, cjRecord: 200, totalRecord: 355, totalBy: { name: 'Standard' } },
      { recordType: 'WCH', ageCategory: 'Senior', gender: 'Men', weightClass: '94kg', snatchRecord: 170, cjRecord: 205, totalRecord: 372, totalBy: { name: 'Canadian Holder', date: '2025-05-18' } },
    ],
    standards: [
      { ageCategory: 'Senior', gender: 'Women', weightClass: '64kg', standardA: 210, standardB: 190 },
      { ageCategory: 'Junior', gender: 'Men', weightClass: '88kg', standardA: 300, standardB: 280 },
      { ageCategory: 'Junior', gender: 'Men', weightClass: '94kg', standardA: 312, standardB: 291 },
      { ageCategory: 'Junior', gender: 'Men', weightClass: '88+kg', standardA: 305, standardB: 285 },
      { federation: 'BWL', ageCategory: 'U20', gender: 'Men', weightClass: '94kg', standardA: 300 },
      { federation: 'WCH', ageCategory: 'Junior', gender: 'Men', weightClass: '94kg', standardA: 297, standardB: 282 },
    ],
    qualifying_totals: [
      { eventName: 'National Championships', gender: 'Women', ageCategory: 'Senior', weightClass: '64kg', qualifyingTotal: 170 },
      { eventName: 'National Championships', gender: 'Men', ageCategory: 'Senior', weightClass: '88kg', qualifyingTotal: 260 },
      { eventName: '2027 English Age Group Championships', federation: 'BWL', gender: 'Men', ageCategory: 'U20', weightClass: '94kg', qualifyingTotal: 214, invitationTotal: 289 },
      { eventName: '2027 Canadian Junior Championships', federation: 'WCH', gender: 'Men', ageCategory: 'Junior', weightClass: '94kg', qualifyingTotal: 180 },
    ],
    intl_rankings: [
      { legacyId: 1, meet: 'Fixture Worlds', ranking: 1, name: 'Intl Fixture', weightClass: '64kg', total: 240, percentA: 104.5, gender: 'Women', ageCategory: 'Senior' },
      { meet: 'Fixture Pan Ams', name: 'Intl Second', gender: 'Women', ageCategory: 'Senior' },
    ],
    wso_records: [
      {
        wso: WSO,
        ageCategory: 'Senior',
        gender: 'Women',
        weightClass: '64kg',
        snatchRecord: 95,
        cjRecord: 118,
        totalRecord: 210,
        snatchBy: { name: 'Wso Holder', date: '2025-05-05', location: 'Raleigh' },
        cjBy: { name: 'Standard' },
        totalBy: { name: 'Wso Holder', date: '2025-05-05', location: 'Raleigh' },
      },
      { wso: WSO, ageCategory: 'Youth 16-17', gender: 'Men', weightClass: '73kg', snatchRecord: 100 },
      { wso: WSO, ageCategory: 'Senior', gender: 'Men', weightClass: '94kg', snatchRecord: 130, cjRecord: 160, totalRecord: 288 },
      { wso: WSO, ageCategory: 'Senior', gender: 'Men', weightClass: '88+kg', snatchRecord: 126, cjRecord: 155, totalRecord: 280 },
    ],
    saved_sessions: [
      {
        userId: USER,
        sessionId: SAVED_SESSION_ID,
        meet: UPCOMING,
        sessionNumber: 1,
        platform: 'Red',
        weightClass: '63',
        startTime: '09:00:00',
        date: '2026-11-14',
        notes: 'Bring chalk',
        athleteNames: [LIFTER],
        updatedAt: NOW - 60_000,
      },
      { userId: USER, sessionId: `${SAVED_SESSION_ID}-bare`, meet: UPCOMING, sessionNumber: 2, platform: 'Blue', athleteNames: [], updatedAt: NOW - 30_000 },
    ],
    user_preferences: [{ userId: USER, autoUnsaveStartedSessions: true, updatedAt: NOW - 60_000 }],
  };
}

const LOGIN_CODES = {
  'fixture-pending': { status: 'pending' },
  'fixture-too-soon': { status: 'pending', lastPolledAt: NOW - 1_000 },
  'fixture-denied': { status: 'denied' },
  'fixture-collected': { status: 'collected', approvedBy: USER },
  'fixture-approved': { status: 'approved', approvedBy: USER },
} as const;

async function deviceLogins() {
  return await Promise.all(
    Object.entries(LOGIN_CODES).map(async ([deviceCode, standing]) => ({
      deviceCodeHash: await sha256Hex(deviceCode),
      userCode: deviceCode,
      deviceName: 'fixture',
      createdAt: NOW - 60_000,
      expiresAt: NOW + 60_000,
      ...standing,
    })),
  );
}

const RANDOM_FIELDS: Record<string, Record<string, string>> = {
  'deviceLogin:start': { deviceCode: 'fixture-device-code', userCode: 'FIXT-CODE' },
  'deviceLogin:poll': { token: 'fixture-token', tokenId: 'fixture-token-id' },
};

function withoutLiveCodes(fn: string, body: unknown): unknown {
  if (!isRecord(body)) return body;
  const fixed = Object.entries(RANDOM_FIELDS[fn] ?? {}).filter(([field]) => typeof body[field] === 'string' && body[field] !== '');
  return { ...body, ...Object.fromEntries(fixed) };
}

async function signingKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return JSON.stringify({ ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid: 'fixture' });
}

async function seededContext(fn: string, recordedBefore: number) {
  const world = fn in WEBSITE_FUNCTIONS ? await websiteSeed(USER, NOW) : { ...seed(), device_logins: await deviceLogins() };
  const store = fakeMutationCtx(world, [{ _id: '_storage:fixture', _creationTime: NOW - 1_000, size: 52_000, contentType: 'application/pdf' }]);
  if (fn === 'ageGroups:mine' && recordedBefore === 0) await store.db.insert('age_groups', { userId: USER, group: '13to17' });
  if (fn === 'results:wrapped') {
    await store.db.insert('lifting_results', result(TWIN, '2026-05-01', 'Spring Twin Open', {
      age: "Men's 16-17 Age Group 79kg", lifterId: '30003', lifterMatch: 'history',
    }));
  }
  await writeView(
    { db: store.db } as never,
    RESULT_NAMES_VIEW,
    textChunks(directoryText([LIFTER, SECOND_LIFTER, PROLIFIC, BRITISH_LIFTER, CANADIAN_LIFTER, ...NARROW_NAMES].sort())),
    [],
    { text: true },
  );
  const meetNames = [UPCOMING, ONGOING, COMPLETED, '2025 Wire Fixture Fall Open'].sort(compareBytes);
  await writeView({ db: store.db } as never, MEET_NAMES_VIEW, jsonChunks(meetNames), []);
  return store;
}

const PREMIUM: ReadonlySet<string> = new Set<string>([...PREMIUM_FUNCTIONS, ...PREMIUM_ACTIONS]);

function registered(fn: string): unknown {
  const [module, name] = fn.split(':');
  const found = module === undefined || name === undefined ? undefined : MODULES[module]?.[name];
  if (found === undefined) throw new Error(`no Convex function ${fn}`);
  return found;
}

async function answer(fn: string, args: Record<string, unknown>, recordedBefore: number): Promise<unknown> {
  const store = await seededContext(fn, recordedBefore);
  if (fn === 'emailSubscriptions:known') jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(ONE_SIGNAL_USER));
  const auth = { getUserIdentity: async () => CLERK_IDENTITY };
  const ctx = { ...store.ctx, auth };
  const run = (ref: unknown, runArgs: unknown) => handlerOf(registered(getFunctionName(ref as never)))(ctx, runArgs);
  const kind = HELD_FUNCTIONS[fn];
  const called = PREMIUM.has(fn) ? { ...args, pass: PASS } : args;
  if (kind === 'action') return await handlerOf(registered(fn))({ auth, scheduler: ctx.scheduler, runQuery: run, runMutation: run }, called);
  return await handlerOf(registered(fn))(ctx, called);
}

function isTextAnswer(value: unknown): value is { json: string; etag?: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return 'json' in value && typeof value.json === 'string' && keys.every((key) => key === 'json' || key === 'etag');
}

function decoded(value: unknown): { encoding: WireEncoding; body: unknown } {
  if (isTextAnswer(value)) {
    const body: unknown = JSON.parse(value.json);
    return { encoding: 'jsonText', body };
  }
  return { encoding: 'value', body: value === undefined ? null : value };
}

const environment = {
  MEETCAL_TOKEN_SIGNING_KEY: '',
  CONVEX_SITE_URL: 'https://fixture.convex.site',
  DEVICE_LOGIN_URL: '',
  ONESIGNAL_APP_ID: 'fixture-app',
  ONESIGNAL_REST_API_KEY: 'fixture-key',
};
const ONE_SIGNAL_USER = { subscriptions: [{ type: 'Email', token: 'fixture@example.com', enabled: false }] };
const environmentBefore = new Map(Object.keys(environment).map((name) => [name, process.env[name]]));

beforeAll(async () => {
  Object.assign(process.env, environment, { MEETCAL_TOKEN_SIGNING_KEY: await signingKey() });
});

afterAll(() => {
  for (const [name, value] of environmentBefore) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const updating = process.env.MEETCAL_UPDATE_FIXTURES === '1';
const files = readdirSync(WIRE_FIXTURE_DIR).filter((file) => file.endsWith('.json')).sort();

const siteUrl = process.env.CONVEX_SITE_URL;

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  jest.spyOn(crypto, 'randomUUID').mockReturnValue(MADE_UP_TOKEN_ID);
  process.env.CONVEX_SITE_URL = 'https://fixture.convex.site';
  fetchJsonMock.mockResolvedValue(SPORT80_LISTING);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (siteUrl === undefined) delete process.env.CONVEX_SITE_URL;
  else process.env.CONVEX_SITE_URL = siteUrl;
});

const APP_API = join(__dirname, '..', 'src', 'lib', 'api');
const PREMIUM_NAME_LIST = 'premium-queries.ts';

function functionsTheAppCalls(): string[] {
  const modules = readdirSync(APP_API).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== PREMIUM_NAME_LIST);
  const called = modules.flatMap((file) =>
    [...readFileSync(join(APP_API, file), 'utf8').matchAll(/'([A-Za-z]\w*:[A-Za-z]\w*)'/g)].map(([, name]) => name ?? ''),
  );
  return [...new Set(called)].sort();
}

describe('wire fixtures', () => {
  it('are one file for each recorded function', () => {
    expect(files).toEqual(Object.keys(HELD_FUNCTIONS).map(wireFixtureFile).sort());
  });

  it('cover every function the app calls', () => {
    const called = functionsTheAppCalls();
    expect(called).toContain('meets:packageForMeet');
    expect(called.filter((fn) => !files.includes(wireFixtureFile(fn)))).toEqual([]);
  });

  it.each(Object.keys(HELD_FUNCTIONS))('%s answers what its fixture holds', async (fn) => {
    const fixture = readWireFixture(fn);
    const answers = [];
    const encodings = new Set<WireEncoding>();
    for (const { args, hiddenFederations, body } of fixture.answers) {
      const live = decoded(withoutLiveCodes(fn, await answer(fn, args, answers.length)));
      const optIn = asksForHiddenFederations(args) ? { hiddenFederations: true } : {};
      encodings.add(live.encoding);
      if (!updating) {
        expect(live.encoding).toBe(fixture.encoding);
        expect({ hiddenFederations }).toEqual(optIn);
        expect(live.body).toEqual(body);
      }
      answers.push({ args, ...optIn, body: live.body });
    }
    expect(encodings.size).toBe(1);
    if (updating) {
      const updated = { function: fn, encoding: [...encodings][0], answers };
      writeFileSync(join(WIRE_FIXTURE_DIR, wireFixtureFile(fn)), `${JSON.stringify(updated, null, 2)}\n`);
    }
  });
});
