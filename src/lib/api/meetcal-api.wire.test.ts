import * as Effect from 'effect/Effect';

import { bestsKey } from '@/lib/athletes';
import { readWireFixture, wireAnswer, type WireAnswer } from '../../../convex-tests/wireFixture';
import { clubMeetStatsFromApi } from '@/lib/database/fetch-club-stats';
import { generateMeetSubmissionUploadUrl, submitMeet } from '@/test-support/promised-submission';
import { isAgeGroup } from '@/lib/age-group';
import { accountAgeGroup, accountAgeGroupRecorded } from './age-groups-api';
import { emailKnown } from './email-subscriptions-api';
import { policyAcceptanceDue, policyAcceptanceRecorded } from './policy-acceptances-api';
import { yearBestsOf } from './results-api';
import { clearHttpValidatorCache } from './revalidated-reads';
import type { SavedSessionWriteRevision } from './saved-sessions-api';
import { resetServerClockForTests } from './server-clock';
import { isClockCall } from '@/test-support/json-transport-stub';
import type { ApiCall } from './transport';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { subscribeTestUser } from '@/test-support/subscriber';
import { freshAnswer } from '@/test-support/fresh-answer';
import { fetchAccessPass, refreshServerEntitlement, issueSiriToken, deleteSavedSession, deleteSavedSessions, fetchApiAdaptiveRecords, fetchApiAthletes, fetchApiAthletesWithSession, fetchApiClubMeets, fetchApiClubMeetStats, fetchApiClubNamesTagged, fetchApiIntlRankingsTagged, fetchApiMeetByName, fetchApiMeetPackageConditional, fetchApiMeets, fetchApiNationalRankingsTagged, fetchApiQualifyingTotalCategories, fetchApiQualifyingTotalsTagged, fetchApiRecentResultsByNames, fetchApiRecordCategories, fetchApiRecords, fetchApiResultsByNames, fetchApiRosterTagged, fetchApiSchedule, fetchApiStandardsTagged, fetchApiWsoAgeGroups, fetchApiWsoListTagged, fetchApiWsoRecordsTagged, fetchAthlete, fetchSavedSessions, fetchUserPreferences, fetchWrapped, patchAutoUnsavePreference, putSavedSession, searchApi } from '@/test-support/promised';

beforeEach(subscribeTestUser);

const NOW = Date.UTC(2026, 9, 1, 12);
const TOKEN = 'clerk-session-token';

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function row(value: unknown): Row {
  if (!isRow(value)) throw new Error(`expected an object, got ${JSON.stringify(value)}`);
  return value;
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error(`expected an array, got ${JSON.stringify(value)}`);
  return value.map(row);
}

function text(args: Row, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') throw new Error(`argument ${key} is not text`);
  return value;
}

function optionalText(args: Row, key: string): string | undefined {
  return args[key] === undefined ? undefined : text(args, key);
}

function number(args: Row, key: string): number {
  const value = args[key];
  if (typeof value !== 'number') throw new Error(`argument ${key} is not a number`);
  return value;
}

function optionalNumber(args: Row, key: string): number | undefined {
  return args[key] === undefined ? undefined : number(args, key);
}

function textList(args: Row, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value) || !value.every((name) => typeof name === 'string')) throw new Error(`argument ${key} is not a list of names`);
  return value;
}

const names = (args: Row): string[] => textList(args, 'names');

function revision(args: Row): SavedSessionWriteRevision | undefined {
  return args.device === undefined ? undefined : { device: text(args, 'device'), rev: optionalNumber(args, 'rev') ?? 0 };
}

function sessionToSave(args: Row): Parameters<typeof putSavedSession>[2] {
  return {
    meet: text(args, 'meet'),
    session_number: optionalNumber(args, 'session_number') ?? 0,
    platform: text(args, 'platform'),
    weight_class: optionalText(args, 'weight_class'),
    start_time: optionalText(args, 'start_time'),
    date: optionalText(args, 'date'),
    notes: optionalText(args, 'notes'),
    athlete_names: args.athlete_names === undefined ? undefined : textList(args, 'athlete_names'),
  };
}

function pick(source: Row, keys: readonly string[]): Row {
  return Object.fromEntries(keys.map((key) => [key, source[key]]));
}

function omit(source: Row, keys: readonly string[]): Row {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}

const TIED_TOTAL = 184;
const RESULT_FIELDS_THE_APP_DROPS = ['id', 'federation', 'adaptive'];

function expectSameRowsOnTheirKeys(mapped: readonly object[], body: unknown) {
  const sent = rows(body);
  expect(mapped).toHaveLength(sent.length);
  mapped.forEach((kept, index) => expect(kept).toEqual(pick(sent[index] ?? {}, Object.keys(kept))));
}

function sentArgs(call: ApiCall): Row {
  return Object.fromEntries(Object.entries(call.args).filter(([key, value]) => value !== undefined && key !== 'pass' && key !== 'ifNoneMatch'));
}

function serve(fn: string, answer: WireAnswer, encode: (body: unknown) => unknown): ApiCall[] {
  const calls: ApiCall[] = [];
  setApiTransportForTests(async (call) => {
    if (isClockCall(call)) return Date.now();
    if (call.fn !== fn) throw new Error(`unexpected call to ${call.fn}`);
    calls.push(call);
    return encode(answer.body);
  });
  return calls;
}

type Check = (args: Row, body: unknown) => Promise<void>;

const CHECKS: Record<string, Check> = {
  'meets:list': async (_args, body) => {
    const meets = await fetchApiMeets();
    expect(meets).toHaveLength(rows(body).length);
    rows(body).forEach((sent, index) =>
      expect(meets[index]).toMatchObject({
        id: sent.id,
        name: sent.name,
        status: sent.status,
        venueMapPdfUrl: sent.venue_map_pdf_url,
        venueMapAppleUrl: sent.venue_map_apple_url,
        dates: { start: sent.start_date, end: sent.end_date },
        time: { timeZone: sent.time_zone },
      }),
    );
  },
  'meets:details': async (args, body) => {
    const sent = row(body);
    expect(await fetchApiMeetByName(text(args, 'meet'))).toMatchObject({
      id: sent.id,
      name: sent.name,
      venue: { name: sent.venue_name, address: { street: sent.venue_street, city: sent.venue_city, state: sent.venue_state, zip: sent.venue_zip } },
      venueMapPdfUrl: sent.venue_map_pdf_url,
      venueMapAppleUrl: sent.venue_map_apple_url,
      dates: { start: sent.start_date, end: sent.end_date },
    });
  },
  'meets:schedule': async (args, body) => {
    const schedule = await fetchApiSchedule(text(args, 'meet'));
    const platforms = schedule.flatMap((day) =>
      day.sessions.flatMap((session) => session.platforms.map((platform) => [day.fullDate, session.number, platform.platform, platform.weightClass])),
    );
    expect(platforms).toEqual(rows(body).map((sent) => [sent.date, sent.session_id, sent.platform, sent.weight_class]));
  },
  'meets:athletes': async (args, body) => {
    const athletes = await fetchApiAthletes(text(args, 'meet'));
    expect(athletes.map((athlete) => [athlete.memberId, athlete.name, athlete.club, athlete.wso ?? null, athlete.entryTotal, athlete.session?.number ?? null])).toEqual(
      rows(body).map((sent) => [sent.member_id, sent.name, sent.club, sent.wso, sent.entry_total, sent.session_number]),
    );
  },
  'meets:athletesSessions': async (args, body) => {
    const meet = text(args, 'meet');
    const sessionNumber = optionalNumber(args, 'sessionNumber');
    const athletes = sessionNumber === undefined
      ? await freshAnswer(fetchApiRosterTagged(meet, null))
      : await fetchApiAthletesWithSession(meet, sessionNumber, 'Red');
    expect(athletes.map((athlete) => [athlete.name, athlete.wso ?? null, athlete.session?.number ?? null, athlete.session?.date ?? null])).toEqual(
      rows(body).map((sent) => [sent.name, sent.wso, sent.session_number, sent.date]),
    );
  },
  'meets:packageForMeet': async (args, body) => {
    const sent = row(body);
    const fetched = await fetchApiMeetPackageConditional(text(args, 'meet'), text(args, 'historyCutoffDate'));
    expect(fetched).toEqual({
      status: 'fresh',
      etag: expect.any(String),
      package: {
        ...omit(sent, ['schedule', 'year_bests']),
        schedule: rows(sent.schedule).flatMap((day) =>
          rows(day.sessions).flatMap((session) =>
            rows(session.platforms).map((platform) => ({ date: day.date, session_id: session.session_id, ...platform })),
          ),
        ),
        year_bests_by_name: Object.fromEntries(rows(sent.year_bests).map((best) => [best.name, omit(best, ['name'])])),
      },
    });
  },
  'results:byNames': async (args, body) => {
    const results = await fetchApiResultsByNames(names(args));
    expect(results).toEqual(rows(body).map((sent) => omit(sent, RESULT_FIELDS_THE_APP_DROPS)));
  },
  'results:athlete': async (args, body) => {
    const sent = row(body);
    const lookup = await fetchAthlete({
      name: text(args, 'name'),
      lifter: optionalText(args, 'lifter'),
      membership: optionalText(args, 'membership'),
      other: args.other === true,
    });
    if (sent.kind === 'choose') {
      expect(lookup).toEqual({
        kind: 'choose',
        name: sent.name,
        lifters: rows(sent.lifters).map((lifter) => ({ id: lifter.id, name: lifter.name, label: lifter.label, results: lifter.results, latestDate: lifter.latest_date })),
        otherResults: sent.other_results,
      });
      return;
    }
    const current = row(row(sent.prs).current);
    const index = (value: unknown) => (typeof value === 'number' ? value : -1);
    expect(lookup).toEqual({
      kind: 'results',
      lifter: sent.lifter === null ? null : { id: row(sent.lifter).id, name: row(sent.lifter).name, label: row(sent.lifter).label },
      rows: rows(JSON.parse(text(sent, 'json'))).map((result) => omit(result, RESULT_FIELDS_THE_APP_DROPS)),
      prs: { snatch: index(current.snatch), cj: index(current.cj), total: index(current.total) },
    });
  },
  'results:recent': async (args, body) => {
    const results = await fetchApiRecentResultsByNames(names(args), text(args, 'cutoffDate'));
    expect(results).toEqual(rows(body).map((sent) => omit(sent, RESULT_FIELDS_THE_APP_DROPS)));
  },
  'results:bests': async (args, body) => {
    const weights = (sent: Record<string, unknown>) => ({ bestSnatch: sent.best_snatch, bestCJ: sent.best_cj, bestTotal: sent.best_total });
    const entered = rows(args.memberships ?? []).map((entry) => ({ name: text(entry, 'name'), memberId: text(entry, 'memberId') }));
    const asked = entered.length > 0 ? entered : names(args).map((name) => ({ name }));
    const bests = await Effect.runPromise(yearBestsOf(asked, text(args, 'cutoffDate')));
    expect(bests).toEqual(
      Object.fromEntries(rows(body).flatMap((sent) =>
        entered.length > 0
          ? rows(sent.entrants).map((own) => [bestsKey({ name: String(sent.name), memberId: text(own, 'member_id') }), { ...weights(own), own: true }])
          : [[sent.name, weights(sent)]])),
    );
  },
  'results:search': async (args, body) => {
    const sent = row(body);
    expect(await searchApi(text(args, 'query'), optionalText(args, 'startDate'), optionalText(args, 'endDate'))).toEqual({
      matchedName: sent.matched_name,
      suggestions: sent.suggestions,
      results: rows(sent.results).map((result) => omit(result, RESULT_FIELDS_THE_APP_DROPS)),
      truncated: sent.truncated,
    });
  },
  'results:wrapped': async (args, body) => {
    const year = optionalNumber(args, 'year');
    if (year === undefined) throw new Error('argument year is missing');
    const pickedYear = args.picked === true ? optionalNumber(args, 'pickedYear') ?? year : undefined;
    expect(await fetchWrapped(text(args, 'query'), year, pickedYear)).toEqual(body);
  },
  'reference:records': async (_args, body) => expectSameRowsOnTheirKeys(await fetchApiRecords(), body),
  'reference:standards': async (_args, body) => expectSameRowsOnTheirKeys(await freshAnswer(fetchApiStandardsTagged(null)), body),
  'reference:qualifyingTotals': async (_args, body) => expectSameRowsOnTheirKeys(await freshAnswer(fetchApiQualifyingTotalsTagged(null)), body),
  'reference:recordCategories': async (_args, body) => expectSameRowsOnTheirKeys(await fetchApiRecordCategories(), body),
  'reference:qualifyingTotalCategories': async (_args, body) =>
    expectSameRowsOnTheirKeys(await fetchApiQualifyingTotalCategories(), body),
  'reference:intlRankings': async (_args, body) => expectSameRowsOnTheirKeys(await freshAnswer(fetchApiIntlRankingsTagged(null)), body),
  'reference:nationalRankings': async (args, body) => {
    const rankings = await freshAnswer(fetchApiNationalRankingsTagged(null, text(args, 'federation'), text(args, 'ageCategory')));
    expectSameRowsOnTheirKeys(rankings, body);
    expect(rankings.filter(({ total }) => total === TIED_TOTAL).map(({ rank }) => rank)).toEqual([1, 1, 1]);
  },
  'reference:wsoRecords': async (args, body) =>
    expectSameRowsOnTheirKeys(await freshAnswer(fetchApiWsoRecordsTagged(null, text(args, 'wso'), optionalText(args, 'ageCategory'), optionalText(args, 'gender'))), body),
  'reference:adaptiveRecords': async (args, body) =>
    expectSameRowsOnTheirKeys(await fetchApiAdaptiveRecords(text(args, 'gender')), body),
  'reference:wsoList': async (_args, body) => expect(await freshAnswer(fetchApiWsoListTagged(null))).toEqual(body),
  'reference:wsoAgeGroups': async (args, body) => expect(await fetchApiWsoAgeGroups(text(args, 'wso'))).toEqual(body),
  'reference:clubs': async (_args, body) => expect(await freshAnswer(fetchApiClubNamesTagged(null))).toEqual(body),
  'reference:clubMeets': async (args, body) =>
    expect(await fetchApiClubMeets(text(args, 'club'))).toEqual(rows(row(body).meets).map((sent) => pick(sent, ['meet', 'date']))),
  'reference:clubMeetStats': async (args, body) => {
    const sent = row(body);
    expect(clubMeetStatsFromApi(await fetchApiClubMeetStats(text(args, 'club'), text(args, 'meet')))).toEqual({
      totalAthletes: sent.total_athletes,
      goldMedals: sent.gold_medals,
      silverMedals: sent.silver_medals,
      bronzeMedals: sent.bronze_medals,
      totalPRs: sent.total_prs,
      perfect6for6: sent.perfect_6_for_6,
      totalWeightLifted: sent.total_weight_lifted,
      snatchMakeRate: sent.snatch_make_rate,
      cjMakeRate: sent.cj_make_rate,
      combinedMakeRate: sent.combined_make_rate,
    });
  },
  'users:savedSessions': async (_args, body) => expect(await fetchSavedSessions(TOKEN)).toEqual(row(body).sessions),
  'users:putSavedSession': async (args, body) =>
    expect(await putSavedSession(TOKEN, text(args, 'sessionId'), sessionToSave(args), revision(args))).toEqual(body),
  'users:deleteSavedSession': async (args, body) =>
    expect(await deleteSavedSession(TOKEN, text(args, 'sessionId'), revision(args))).toEqual(body),
  'users:deleteSavedSessions': async (args, body) =>
    expect(await deleteSavedSessions(TOKEN, optionalText(args, 'meet'), revision(args))).toEqual(body),
  'users:preferences': async (_args, body) => expect(await fetchUserPreferences(TOKEN)).toEqual(body),
  'users:setAutoUnsave': async (args, body) => expect(await patchAutoUnsavePreference(TOKEN, args.enabled === true)).toEqual(body),
  'apiTokens:issue': async (_args, body) => expect(await issueSiriToken(TOKEN)).toEqual(body),
  'accessPass:pass': async (_args, body) => expect(await fetchAccessPass(TOKEN)).toEqual(body),
  'entitlements:refresh': async (_args, body) => expect(await refreshServerEntitlement(TOKEN)).toEqual(body),
  'emailSubscriptions:known': async (args, body) => expect(await Effect.runPromise(emailKnown(TOKEN, text(args, 'email')))).toBe(row(body).known),
  'ageGroups:mine': async (_args, body) => expect(await Effect.runPromise(accountAgeGroup(TOKEN))).toBe(row(body).group),
  'ageGroups:record': async (args, body) => {
    if (!isAgeGroup(args.group)) throw new Error('the fixture records no age group');
    expect(await Effect.runPromise(accountAgeGroupRecorded(TOKEN, args.group))).toBe(row(body).group);
  },
  'policyAcceptances:isDue': async (args, body) =>
    expect(await Effect.runPromise(policyAcceptanceDue(TOKEN, number(args, 'accountCreatedAt')))).toBe(row(body).due),
  'policyAcceptances:record': async (args) => expect(await Effect.runPromise(policyAcceptanceRecorded(TOKEN, number(args, 'acceptedAt')))).toBeUndefined(),
  'meetSubmissions:generateUploadUrl': async (_args, body) => expect(await generateMeetSubmissionUploadUrl(TOKEN)).toBe(row(body).uploadUrl),
  'meetSubmissions:submit': async (args) => {
    const files = rows(args.files).map((file) => ({ storageId: text(file, 'storageId'), name: text(file, 'name') }));
    await expect(
      submitMeet(TOKEN, {
        meetName: text(args, 'meetName'),
        startDate: text(args, 'startDate'),
        endDate: optionalText(args, 'endDate') ?? null,
        contactEmail: optionalText(args, 'contactEmail') ?? null,
        files,
      }),
    ).resolves.toBeUndefined();
  },
};

const isAskedByTheApp = ({ hiddenFederations, args }: WireAnswer) => hiddenFederations !== true && args.latestOnly !== true;

const CASES = Object.entries(CHECKS).flatMap(([fn, check]) => {
  const fixture = readWireFixture(fn);
  return fixture.answers.filter(isAskedByTheApp).map((answer, index) => ({ fn, index, answer, check, encode: (body: unknown) => wireAnswer(fixture, body) }));
});

describe("the app reads the server's answers (fixtures/wire)", () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    resetServerClockForTests();
    clearHttpValidatorCache();
  });

  afterEach(() => {
    setApiTransportForTests(null);
    resetServerClockForTests();
    jest.restoreAllMocks();
  });

  it.each(CASES)('$fn answer $index', async ({ fn, answer, check, encode }) => {
    const calls = serve(fn, answer, encode);
    await check(answer.args, answer.body);
    expect(calls.map(sentArgs)).toEqual([answer.args]);
  });
});
