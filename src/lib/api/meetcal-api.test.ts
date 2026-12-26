import * as Effect from 'effect/Effect';
import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { NAMES_QUERY_CHUNK_SIZE, SMALL_ROWS_NAMES_CHUNK_SIZE } from '@/lib/api/results-api';
import { savedSessionRows, savedSessionsDeleted } from '@/lib/api/saved-sessions-api';
import { fetchUserPreferences, patchAutoUnsavePreference } from '@/lib/api/user-preferences-api';
import { isolateApiTests } from '@/test-support/api-test-state';
import { apiRequestsStarted, MeetCalApiError, MeetCalApiTimeoutError, request } from '@/lib/api/meetcal-api';
import { refreshServerEntitlement, fetchAccessPass } from '@/lib/api/entitlement-api';
import { loadAccessPass } from '@/lib/access-pass';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { issueSiriToken, revokeApiToken } from '@/lib/api/siri-tokens-api';
import { callQuery, taggedAnswer } from '@/test-support/json-transport-stub';
import { answer, apiFailure, installTransport, queueTransport } from '@/test-support/recording-transport';
import { ACCESS_PASS_LAST_WAIT_MS, ACCESS_PASS_READY_TIMEOUT_MS, ACCESS_PASS_TIMEOUT_MS, isPremiumCall, resetAccessPassSourceForTests, setAccessPassSource } from './premium-queries';
import { TransportRequestError, type ApiCall } from './transport';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate, YEAR_BESTS_YEARS } from '@/utils/dateTime';
import { itemAt } from '@/test-support/checked-access';
import { REQUEST_INACTIVITY_TIMEOUT_MS } from '@/lib/api/network-policy';
import { SUBSCRIBER_PASS, subscribeTestUser } from '@/test-support/subscriber';
import { freshAnswer } from '@/test-support/fresh-answer';
import { athleteRow, meetRow, resultRow } from '@/test-support/wire-rows';
import { deferred } from '@/test-support/async';
import { setConnected } from '@/test-support/network';
import { deleteSavedSession, deleteSavedSessions, fetchApiAdaptiveRecords, fetchApiAthletes, fetchApiAthletesWithSession, fetchApiClubMeets, fetchApiClubMeetStats, fetchApiClubNamesTagged, fetchApiIntlRankingsTagged, fetchApiMeetByName, fetchApiMeetPackageConditional, fetchApiMeets, fetchApiNationalRankingsTagged, fetchApiQualifyingTotalsTagged, fetchApiRecentResultsByNames, fetchApiRecords, fetchApiResultsByNames, fetchApiSchedule, fetchApiStandardsTagged, fetchApiWsoAgeGroups, fetchApiWsoListTagged, fetchApiWsoRecordsTagged, fetchApiYearBestsByNames, fetchSavedSessions, putSavedSession, searchApi } from '@/test-support/promised';

beforeEach(subscribeTestUser);
isolateApiTests();

function never(): Promise<never> {
  return new Promise<never>(() => {});
}

function failingAfter(ms: number, status: number): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(apiFailure(status)), ms));
}

describe('meetcal API client', () => {
  it('carries the Clerk token on authenticated calls and never on public reads or the clock', async () => {
    const { lastCall, clockCalls } = installTransport((call) =>
      call.fn === 'users:preferences' ? { auto_unsave_started_sessions: true } : answer([])(call),
    );

    await expect(fetchUserPreferences('clerk-token')).resolves.toEqual({
      auto_unsave_started_sessions: true,
    });
    expect(lastCall()).toEqual({
      path: '/users/me/preferences',
      fn: 'users:preferences',
      kind: 'query',
      args: {},
      token: 'clerk-token',
    });

    await freshAnswer(fetchApiClubNamesTagged(null));
    expect(lastCall().fn).toBe('reference:clubs');
    expect(lastCall().token).toBeUndefined();
    expect(clockCalls().length).toBeGreaterThan(0);
    expect(clockCalls().every((call) => call.token === undefined)).toBe(true);
  });

  it('reads plain array list endpoints', async () => {
    const { dataCalls } = installTransport(answer(['Carolina', 'Ohio']));

    await expect(freshAnswer(fetchApiWsoListTagged(null))).resolves.toEqual(['Carolina', 'Ohio']);
    await expect(fetchApiWsoAgeGroups('Carolina')).resolves.toEqual(['Carolina', 'Ohio']);
    await expect(freshAnswer(fetchApiClubNamesTagged(null))).resolves.toEqual(['Carolina', 'Ohio']);

    expect(dataCalls().map(({ fn, args }) => [fn, args])).toEqual([
      ['reference:wsoList', { pass: SUBSCRIBER_PASS }],
      ['reference:wsoAgeGroups', { wso: 'Carolina', pass: SUBSCRIBER_PASS }],
      ['reference:clubs', { pass: SUBSCRIBER_PASS }],
    ]);
    expect(dataCalls().every((call) => call.kind === 'query' && call.conditional === true)).toBe(true);
  });

  it('rejects the retired wrapped WSO list shape', async () => {
    installTransport(answer({ wsos: ['Carolina', 'Ohio'] }));

    await expect(freshAnswer(fetchApiWsoListTagged(null))).rejects.toThrow('/data/wso/ expected an array response');
  });

  it('sends name lists as one array argument, so a comma inside a name stays one name', async () => {
    const { lastCall } = installTransport(answer([]));

    await fetchApiResultsByNames(['Nordstrom, Alexander', 'Athlete B']);

    expect(lastCall()).toMatchObject({
      path: '/lifting-results/by-names',
      fn: 'results:byNames',
      kind: 'query',
    });
    expect(lastCall().args.names).toEqual(['Nordstrom, Alexander', 'Athlete B']);
  });

  it('always sends a cutoff for recent results, defaulting to the shared history window', async () => {
    const { lastCall } = installTransport(answer([]));

    await fetchApiRecentResultsByNames(['Athlete A']);

    expect(lastCall().fn).toBe('results:recent');
    expect(lastCall().args.names).toEqual(['Athlete A']);
    expect(lastCall().args.cutoffDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(lastCall().args.cutoffDate).toBe(getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS));
  });

  it('defaults the year-bests cutoff to the shared one-year window', async () => {
    const { lastCall } = installTransport(answer([]));

    await fetchApiYearBestsByNames(['Athlete A']);

    expect(lastCall().fn).toBe('results:bests');
    expect(lastCall().args.cutoffDate).toBe(getHistoryCutoffDate(YEAR_BESTS_YEARS));
  });

  it.each<[string, () => Promise<unknown>, Partial<ApiCall>, unknown]>([
    [
      'fetchApiMeetByName',
      () => fetchApiMeetByName('Test Meet'),
      { path: '/meets/details', fn: 'meets:details', args: { meet: 'Test Meet' }, conditional: true },
      meetRow('Test Meet'),
    ],
    [
      'fetchApiAthletes',
      () => fetchApiAthletes('Test Meet' as never),
      { path: '/meets/athletes', fn: 'meets:athletes', args: { meet: 'Test Meet' } },
      [],
    ],
    [
      'searchApi',
      () => searchApi('Athlete', '2025-01-01', '2025-12-31'),
      {
        path: '/search',
        fn: 'results:search',
        args: { query: 'Athlete', startDate: '2025-01-01', endDate: '2025-12-31' },
      },
      { matched_name: null, suggestions: [], results: [] },
    ],
    [
      'fetchApiRecords',
      () => fetchApiRecords(),
      { path: '/data/records', fn: 'reference:records', args: {}, conditional: true },
      [],
    ],
    [
      'fetchApiStandardsTagged',
      () => freshAnswer(fetchApiStandardsTagged(null)),
      { path: '/data/standards', fn: 'reference:standards', args: {}, conditional: true },
      [],
    ],
    [
      'fetchApiQualifyingTotalsTagged',
      () => freshAnswer(fetchApiQualifyingTotalsTagged(null)),
      { path: '/data/qualifying-totals', fn: 'reference:qualifyingTotals', args: {}, conditional: true },
      [],
    ],
    [
      'fetchApiIntlRankingsTagged',
      () => freshAnswer(fetchApiIntlRankingsTagged(null)),
      { path: '/data/intl-rankings', fn: 'reference:intlRankings', args: {}, conditional: true },
      [],
    ],
    [
      'fetchApiNationalRankingsTagged',
      () => freshAnswer(fetchApiNationalRankingsTagged(null, 'USAW', 'Senior 89')),
      {
        path: '/data/nat-rankings',
        fn: 'reference:nationalRankings',
        args: { federation: 'USAW', ageCategory: 'Senior 89' },
        conditional: true,
      },
      [],
    ],
    [
      'fetchApiWsoRecordsTagged',
      () => freshAnswer(fetchApiWsoRecordsTagged(null, 'Ohio', 'Senior', 'Men')),
      {
        path: '/data/wso/records',
        fn: 'reference:wsoRecords',
        args: { wso: 'Ohio', ageCategory: 'Senior', gender: 'Men' },
        conditional: true,
      },
      [],
    ],
    [
      'fetchApiAdaptiveRecords',
      () => fetchApiAdaptiveRecords('Men'),
      {
        path: '/data/adaptive',
        fn: 'reference:adaptiveRecords',
        args: { gender: 'Men' },
        conditional: true,
      },
      [],
    ],
    [
      'fetchApiClubMeets',
      () => fetchApiClubMeets('Club A'),
      { path: '/clubs/meets', fn: 'reference:clubMeets', args: { club: 'Club A' } },
      { meets: [], truncated: false },
    ],
    [
      'fetchApiClubMeetStats',
      () => fetchApiClubMeetStats('Club A', 'Test Meet'),
      {
        path: '/clubs/meet-stats',
        fn: 'reference:clubMeetStats',
        args: { club: 'Club A', meet: 'Test Meet' },
      },
      {},
    ],
  ])('%s makes one public query call with the route arguments', async (_name, invoke, expected, body) => {
    const { dataCalls } = installTransport(answer(body));

    await invoke();

    expect(dataCalls()).toHaveLength(1);
    const call = itemAt(dataCalls(), 0);
    expect(call.path).toBe(expected.path);
    expect(call.fn).toBe(expected.fn);
    expect(call.kind).toBe('query');
    expect(call.args).toEqual(isPremiumCall(call.fn, call.args) ? { ...expected.args, pass: SUBSCRIBER_PASS } : expected.args);
    expect(call.args.ifNoneMatch).toBeUndefined();
    expect(call.conditional === true).toBe(expected.conditional === true);
    expect(call.token).toBeUndefined();
  });

  it('fetches a schedule in one request, without the meet details', async () => {
    const { dataCalls } = installTransport(
      answer([
        {
          date: '2026-06-20',
          platform: 'Red',
          session_id: 1,
          start_time: '09:00:00',
          weigh_in_time: '07:00:00',
          weight_class: '60kg',
        },
      ]),
    );

    await fetchApiSchedule('Test Meet');

    expect(dataCalls().map((call) => call.fn)).toEqual(['meets:schedule']);
    expect(itemAt(dataCalls(), 0).args).toEqual({ meet: 'Test Meet' });
  });

  it('sends batch year bests with the cutoff and maps the named list back to a map', async () => {
    const { lastCall } = installTransport(
      answer([
        { name: 'Athlete A', best_snatch: 100, best_cj: 120, best_total: 220 },
        { name: 'Athlete B', best_snatch: 90, best_cj: 110, best_total: 200 },
      ]),
    );

    await expect(
      fetchApiYearBestsByNames(['Athlete A', 'Athlete B'], '2025-06-19'),
    ).resolves.toEqual({
      'Athlete A': { bestSnatch: 100, bestCJ: 120, bestTotal: 220 },
      'Athlete B': { bestSnatch: 90, bestCJ: 110, bestTotal: 200 },
    });

    expect(lastCall()).toEqual({
      path: '/lifting-results/bests',
      fn: 'results:bests',
      kind: 'query',
      args: { names: ['Athlete A', 'Athlete B'], cutoffDate: '2025-06-19', pass: SUBSCRIBER_PASS },
    });
  });

  it('keys batch year bests by names that are not ASCII', async () => {
    const names = ['Andrés Álvarez', 'Zoë Ørsted', '李娜', 'Nordstrom, Alexander'];
    const { lastCall } = installTransport(
      answer(names.map((name, i) => ({ name, best_snatch: 80 + i, best_cj: 100 + i, best_total: 180 + 2 * i }))),
    );

    const bests = await fetchApiYearBestsByNames(names, '2025-06-19');

    expect(lastCall().args.names).toEqual(names);
    expect(Object.keys(bests)).toEqual(names);
    expect(bests['Andrés Álvarez']).toEqual({ bestSnatch: 80, bestCJ: 100, bestTotal: 180 });
    expect(bests['李娜']).toEqual({ bestSnatch: 82, bestCJ: 102, bestTotal: 184 });
  });

  it("keys batch year bests by the caller's spellings, matched through the name fold", async () => {
    installTransport(
      answer([
        { name: 'Jane Doe', best_snatch: 80, best_cj: 100, best_total: 180 },
        { name: 'Somebody Else', best_snatch: 1, best_cj: 1, best_total: 2 },
      ]),
    );

    const bests = await fetchApiYearBestsByNames([' Jane Doe', 'jane  doe', 'Nobody']);

    expect(bests).toEqual({
      ' Jane Doe': { bestSnatch: 80, bestCJ: 100, bestTotal: 180 },
      'jane  doe': { bestSnatch: 80, bestCJ: 100, bestTotal: 180 },
    });
  });

  it('rejects a malformed batch year-bests row, naming its index', async () => {
    const good = { name: 'Athlete A', best_snatch: 100, best_cj: 120, best_total: 220 };

    installTransport(answer([good, { name: 'Athlete B', best_snatch: 100, best_cj: 120 }]));
    await expect(fetchApiYearBestsByNames(['Athlete A', 'Athlete B'])).rejects.toThrow(
      '/lifting-results/bests[1] missing fields: best_total',
    );

    installTransport(answer([good, null]));
    await expect(fetchApiYearBestsByNames(['Athlete A'])).rejects.toThrow(
      '/lifting-results/bests[1] expected an object response',
    );
  });

  it('rejects the retired name-keyed map shape for batch year bests', async () => {
    installTransport(answer({ 'Athlete A': { best_snatch: 100, best_cj: 120, best_total: 220 } }));

    await expect(fetchApiYearBestsByNames(['Athlete A'])).rejects.toThrow(
      '/lifting-results/bests expected an array response',
    );
  });
});

describe('meetcal API client error and auth boundaries', () => {
  it('rejects a conditional answer that is not an object', async () => {
    installTransport(() => null);
    await expect(fetchApiMeets()).rejects.toThrow('/meets expected an object response');

    installTransport(() => [meetRow('Meet A')]);
    await expect(fetchApiMeets()).rejects.toThrow('/meets expected an object response');
  });

  it('reports a timeout as a distinct error type, not a bare Error', async () => {
    jest.useFakeTimers();
    installTransport(() => never());

    const pending = fetchApiMeets().catch((error: unknown) => error);
    jest.advanceTimersByTime(REQUEST_INACTIVITY_TIMEOUT_MS);
    const failure = await pending;

    expect(failure).toBeInstanceOf(MeetCalApiTimeoutError);
    expect(failure).not.toBeInstanceOf(MeetCalApiError);
    expect((failure as MeetCalApiTimeoutError).path).toBe('/meets');
    expect((failure as MeetCalApiTimeoutError).timeoutMs).toBe(REQUEST_INACTIVITY_TIMEOUT_MS);
    expect((failure as MeetCalApiTimeoutError).message).toBe(
      `GET /meets received nothing for ${REQUEST_INACTIVITY_TIMEOUT_MS}ms`,
    );
  });

  it('labels a mutation that times out as POST', async () => {
    jest.useFakeTimers();
    installTransport(() => never());

    const pending = patchAutoUnsavePreference('clerk-token', true).catch((error: unknown) => error);
    jest.advanceTimersByTime(REQUEST_INACTIVITY_TIMEOUT_MS);
    const failure = await pending;

    expect(failure).toBeInstanceOf(MeetCalApiTimeoutError);
    expect((failure as MeetCalApiTimeoutError).message).toBe(
      `POST /users/me/preferences/auto-unsave received nothing for ${REQUEST_INACTIVITY_TIMEOUT_MS}ms`,
    );
  });

  it('does not time out a call that answers just inside the limit, and leaves no timer behind', async () => {
    jest.useFakeTimers();
    const reply = deferred<unknown>();
    installTransport(() => reply.promise);

    const pending = fetchApiClubMeets('Club A');
    await jest.advanceTimersByTimeAsync(0);
    jest.advanceTimersByTime(REQUEST_INACTIVITY_TIMEOUT_MS - 1);
    reply.resolve({ meets: [{ meet: 'Meet A', date: '2026-03-27' }], truncated: false });

    await pending;
    expect(jest.getTimerCount()).toBe(0);
    expect(console.info).toHaveBeenCalledWith('[perf] slow api request', {
      elapsedMs: REQUEST_INACTIVITY_TIMEOUT_MS - 1,
      path: '/clubs/meets',
      fn: 'reference:clubMeets',
    });
  });

  it('lets a connection failure through as is, never as an API status', async () => {
    const dropped = new Error('Connection lost while action was in flight');
    installTransport(() => {
      throw dropped;
    });

    const failure = await fetchApiAthletes('Test Meet' as never).catch((error: unknown) => error);

    expect(failure).toBe(dropped);
    expect(failure).not.toBeInstanceOf(MeetCalApiError);
    expect(failure).not.toBeInstanceOf(MeetCalApiTimeoutError);
  });

  it('does not call the backend when the name list is empty', async () => {
    const { transport } = installTransport(answer([]));
    await expect(fetchApiResultsByNames([])).resolves.toEqual([]);
    await expect(fetchApiRecentResultsByNames([])).resolves.toEqual([]);
    await expect(fetchApiYearBestsByNames([])).resolves.toEqual({});
    expect(transport).not.toHaveBeenCalled();
  });

  it('chunks oversized name lists', async () => {
    const { dataCalls } = installTransport(answer([]));
    const names = Array.from({ length: NAMES_QUERY_CHUNK_SIZE + 1 }, (_, i) => `Athlete ${i}`);

    await fetchApiResultsByNames(names);
    await fetchApiRecentResultsByNames(names, '2024-01-01');

    expect(dataCalls().map((call) => [call.fn, (call.args.names as string[]).length])).toEqual([
      ['results:byNames', NAMES_QUERY_CHUNK_SIZE],
      ['results:byNames', 1],
      ['results:recent', NAMES_QUERY_CHUNK_SIZE],
      ['results:recent', 1],
    ]);
    expect(dataCalls().slice(2).every((call) => call.args.cutoffDate === '2024-01-01')).toBe(true);
    expect(dataCalls().flatMap((call) => call.args.names as string[])).toEqual([...names, ...names]);
  });

  it('sends one request for exactly a chunk of names and two for one more', async () => {
    const { dataCalls, transport } = installTransport(answer([]));
    const names = (count: number) => Array.from({ length: count }, (_, i) => `Athlete ${i}`);

    await fetchApiYearBestsByNames(names(SMALL_ROWS_NAMES_CHUNK_SIZE));
    expect(dataCalls()).toHaveLength(1);

    transport.mockClear();
    await fetchApiYearBestsByNames(names(SMALL_ROWS_NAMES_CHUNK_SIZE + 1));
    expect(dataCalls()).toHaveLength(2);
    expect(dataCalls().map((call) => (call.args.names as string[]).length)).toEqual([
      SMALL_ROWS_NAMES_CHUNK_SIZE,
      1,
    ]);
  });

  it('merges the bests from every chunk', async () => {
    installTransport((call) =>
      (call.args.names as string[]).map((name) => ({ name, best_snatch: 1, best_cj: 2, best_total: 3 })),
    );
    const roster = Array.from({ length: SMALL_ROWS_NAMES_CHUNK_SIZE + 5 }, (_, i) => `Athlete ${i}`);

    const bests = await fetchApiYearBestsByNames(roster);

    expect(Object.keys(bests)).toHaveLength(roster.length);
    expect(bests[`Athlete ${roster.length - 1}`]).toEqual({ bestSnatch: 1, bestCJ: 2, bestTotal: 3 });
  });

  it('shares three bests requests across overlapping selections', async () => {
    let active = 0;
    let peak = 0;
    installTransport(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active -= 1;
      return [];
    });
    const roster = Array.from({ length: 800 }, (_, i) => `Athlete ${i}`);
    await Promise.all([fetchApiYearBestsByNames(roster), fetchApiYearBestsByNames(roster.slice(200))]);
    expect(peak).toBe(3);
  });

  it('stops the other bests requests when one fails', async () => {
    const { transport } = installTransport(async ({ args }) => {
      if (Array.isArray(args.names) && args.names[0] === 'Athlete 100') throw new Error('no answer');
      return new Promise(() => {});
    });
    await expect(fetchApiYearBestsByNames(Array.from({ length: 600 }, (_, i) => `Athlete ${i}`))).rejects.toThrow('no answer');
    const bests = transport.mock.calls.map(([call]) => call).filter(({ fn }) => fn === 'results:bests');
    expect(bests.map(({ args, signal }) => [Array.isArray(args.names) && args.names[0], signal?.aborted])).toEqual([
      ['Athlete 0', true],
      ['Athlete 100', false],
      ['Athlete 200', true],
    ]);
  });

  it('sorts a national start list by bests in 16 requests, not 40, and never over the API cap', async () => {
    const { dataCalls } = installTransport(answer([]));
    const roster = Array.from({ length: 1562 }, (_, i) => `Athlete ${i}`);

    await fetchApiYearBestsByNames(roster);

    expect(dataCalls()).toHaveLength(16);
    const sizes = dataCalls().map((call) => (call.args.names as string[]).length);
    expect(Math.max(...sizes)).toBe(100);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(1562);
  });

  it('stops at the first failing chunk instead of returning a partial roster', async () => {
    let call = 0;
    const { dataCalls } = installTransport((sent) => {
      call += 1;
      if (call === 1) return answer([])(sent);
      throw apiFailure(500);
    });
    const names = Array.from({ length: NAMES_QUERY_CHUNK_SIZE * 2 + 1 }, (_, i) => `Athlete ${i}`);

    const failure = await fetchApiResultsByNames(names).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MeetCalApiError);
    expect((failure as MeetCalApiError).status).toBe(500);
    expect(dataCalls()).toHaveLength(2);
  });

  it('asks for one session of the roster, and matches the platform client-side', async () => {
    const athlete = {
      member_id: '1', name: 'Athlete A', adaptive: false, age: 24, club: 'Club',
      entry_total: 250, gender: 'Men', weight_class: '73kg',
      session_number: 2, session_platform: 'Blue',
    };
    const paddedAthlete = { ...athlete, member_id: '2', name: 'Athlete B', session_platform: 'BLUE ' };
    const goldAthlete = { ...athlete, member_id: '3', name: 'Athlete C', session_platform: 'Gold' };
    const { dataCalls } = installTransport(answer([athlete, paddedAthlete, goldAthlete]));

    const rows = await fetchApiAthletesWithSession('Test Meet' as never, 2, 'Blue');
    expect(rows.map((row) => row.name)).toEqual(['Athlete A', 'Athlete B']);
    expect(rows.map((row) => row.session)).toEqual([
      { number: 2, platform: 'Blue' },
      { number: 2, platform: 'Blue' },
    ]);
    expect(dataCalls()[0]).toMatchObject({
      path: '/meets/athletes-sessions',
      fn: 'meets:athletesSessions',
      kind: 'query',
    });
    expect(callQuery(itemAt(dataCalls(), 0))).toEqual({ meet: 'Test Meet', session_number: '2' });
    expect(itemAt(dataCalls(), 0).args.sessionNumber).toBe(2);
    expect(itemAt(dataCalls(), 0).args.platform).toBeUndefined();

    installTransport(answer({ athletes: [athlete] }));
    await expect(fetchApiAthletesWithSession('Test Meet' as never, 2, 'Blue')).rejects.toThrow(
      '/meets/athletes-sessions expected an array response',
    );
  });

  it('requires an auth token for saved sessions', async () => {
    const { transport } = installTransport(answer({}));
    await expect(fetchSavedSessions('')).rejects.toThrow('requires an auth token');
    await expect(fetchUserPreferences('   ')).rejects.toThrow('requires an auth token');
    expect(transport).not.toHaveBeenCalled();
  });

  it('reads saved sessions with the token', async () => {
    const { lastCall } = installTransport(answer({ sessions: [] }));
    await expect(fetchSavedSessions('clerk-token')).resolves.toEqual([]);
    expect(lastCall()).toEqual({
      path: '/users/me/saved-sessions',
      fn: 'users:savedSessions',
      kind: 'query',
      args: {},
      token: 'clerk-token',
    });
  });

  it('rejects saved-session payloads that are not arrays', async () => {
    installTransport(answer({ sessions: { nope: true } }));
    await expect(fetchSavedSessions('clerk-token')).rejects.toThrow(
      '/users/me/saved-sessions.sessions expected an array response',
    );
  });

  it('fails with a typed failure, and does not crash, on saved sessions it cannot read or send', async () => {
    installTransport(answer({ sessions: { nope: true } }));
    const failures = Effect.all([
      Effect.flip(savedSessionRows('clerk-token')),
      Effect.flip(savedSessionsDeleted('clerk-token', 'Meet', { device: '', rev: 1 })),
    ]);
    await expect(Effect.runPromise(failures)).resolves.toMatchObject([{ _tag: 'AnswerUnreadable' }, { _tag: 'AnswerUnreadable' }]);
  });

  it('rejects saved-session rows missing required fields', async () => {
    installTransport(answer({
      sessions: [{ session_id: 's1', meet: 'Meet' }],
    }));
    await expect(fetchSavedSessions('clerk-token')).rejects.toThrow('missing fields');
  });

  it('maps a valid saved-session payload', async () => {
    installTransport(answer({
      sessions: [{
        session_id: 's1',
        meet: 'Test Meet',
        session_number: 2,
        platform: 'Red',
        athlete_names: ['Athlete A'],
        updated_at: 1,
      }],
    }));
    await expect(fetchSavedSessions('clerk-token')).resolves.toEqual([
      {
        session_id: 's1',
        meet: 'Test Meet',
        session_number: 2,
        platform: 'Red',
        weight_class: null,
        start_time: null,
        date: null,
        notes: null,
        athlete_names: ['Athlete A'],
        updated_at: 1,
      },
    ]);
  });

  it('rejects preferences when the flag is not a boolean', async () => {
    installTransport(answer({ auto_unsave_started_sessions: 'yes' }));
    await expect(fetchUserPreferences('clerk-token')).rejects.toThrow('expected a boolean');
  });

  describe('authenticated /users/me writes', () => {
    const body = {
      meet: '2026 Nationals',
      session_number: 3,
      platform: 'Red',
      weight_class: '71kg',
      start_time: '10:00 AM',
      date: '2026-06-20',
      athlete_names: ['Athlete A'],
    };

    it('refuses to send any write without a usable token', async () => {
      const { transport } = installTransport(answer({}));
      await expect(putSavedSession('', 's1', body)).rejects.toThrow('putSavedSession requires an auth token');
      await expect(deleteSavedSession('  ', 's1')).rejects.toThrow('deleteSavedSession requires an auth token');
      await expect(deleteSavedSessions(null as unknown as string)).rejects.toThrow(
        'deleteSavedSessions requires an auth token',
      );
      await expect(patchAutoUnsavePreference(undefined as unknown as string, true)).rejects.toThrow(
        'patchAutoUnsavePreference requires an auth token',
      );
      expect(transport).not.toHaveBeenCalled();
    });

    it('saves one session through users:putSavedSession with the token and the id intact', async () => {
      const id = '2026 Nationals/Finals-3-Red';
      const { lastCall } = installTransport(answer({ session_id: id, updated_at: 1717171717000 }));

      await expect(putSavedSession('clerk-token', id, body)).resolves.toEqual({
        session_id: id,
        updated_at: 1717171717000,
      });

      expect(lastCall()).toEqual({
        path: `/users/me/saved-sessions/${id}`,
        fn: 'users:putSavedSession',
        kind: 'mutation',
        token: 'clerk-token',
        args: { sessionId: id, ...body },
      });
    });

    it('rejects a save acknowledgement that is missing or mistypes its fields', async () => {
      installTransport(answer({ session_id: 's1' }));
      await expect(putSavedSession('clerk-token', 's1', body)).rejects.toThrow('missing fields: updated_at');
      installTransport(answer({ session_id: 's1', updated_at: '1' }));
      await expect(putSavedSession('clerk-token', 's1', body)).rejects.toThrow('invalid payload');
      installTransport(answer(null));
      await expect(putSavedSession('clerk-token', 's1', body)).rejects.toThrow(
        'putSavedSession expected an object response',
      );
    });

    it('surfaces 401 and 400 on a write as MeetCalApiError with the status', async () => {
      installTransport(() => {
        throw apiFailure(401, { error: 'unauthorized' });
      });
      const unauthorized = await putSavedSession('clerk-token', 's1', body).catch((e: unknown) => e);
      expect(unauthorized).toBeInstanceOf(MeetCalApiError);
      expect((unauthorized as MeetCalApiError).status).toBe(401);

      installTransport(() => {
        throw apiFailure(400, { error: 'too many saved sessions', max: 500 });
      });
      const refused = await putSavedSession('clerk-token', 's1', body).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(MeetCalApiError);
      expect((refused as MeetCalApiError).status).toBe(400);
      expect((refused as MeetCalApiError).body).toContain('too many saved sessions');
    });

    it('deletes one saved session by id and reads the acknowledgement', async () => {
      const { lastCall } = installTransport(answer({ deleted: false }));
      await expect(deleteSavedSession('clerk-token', 'a b-1-Red')).resolves.toEqual({ deleted: false });
      expect(lastCall()).toEqual({
        path: '/users/me/saved-sessions/a b-1-Red',
        fn: 'users:deleteSavedSession',
        kind: 'mutation',
        token: 'clerk-token',
        args: { sessionId: 'a b-1-Red' },
      });
    });

    it('scopes a bulk delete to one meet, or to every meet when none is given', async () => {
      const { lastCall } = installTransport(answer({ deleted_count: 4 }));
      await expect(deleteSavedSessions('clerk-token', 'Meet & Greet')).resolves.toEqual({ deleted_count: 4 });
      expect(lastCall()).toEqual({
        path: '/users/me/saved-sessions',
        fn: 'users:deleteSavedSessions',
        kind: 'mutation',
        token: 'clerk-token',
        args: { meet: 'Meet & Greet' },
      });

      await deleteSavedSessions('clerk-token');
      expect(lastCall().fn).toBe('users:deleteSavedSessions');
      expect(lastCall().kind).toBe('mutation');
      expect(callQuery(lastCall())).toEqual({});
      expect(lastCall().args.meet).toBeUndefined();
    });

    it('sends a write revision with every saved-session write, and none when not given', async () => {
      const revision = { device: '5b1f3c1e-8f0a-4c55-9d43-2b6f8f6e9a10', rev: 42, ackThrough: 40 };
      let installed = installTransport(answer({ session_id: 's1', updated_at: 1 }));
      await putSavedSession('clerk-token', 's1', body, revision);
      expect(installed.lastCall().args).toEqual({ sessionId: 's1', ...body, ...revision });

      installed = installTransport(answer({ deleted: true }));
      await deleteSavedSession('clerk-token', 's1', revision);
      expect(installed.lastCall().args).toEqual({ sessionId: 's1', ...revision });

      installed = installTransport(answer({ deleted_count: 1 }));
      await deleteSavedSessions('clerk-token', 'Meet', revision);
      expect(installed.lastCall().args).toEqual({ meet: 'Meet', ...revision });
      await deleteSavedSessions('clerk-token', undefined, revision);
      expect(installed.lastCall().args).toEqual(revision);

      await deleteSavedSessions('clerk-token', 'Meet');
      expect(installed.lastCall().args).toEqual({ meet: 'Meet' });
    });

    it('distinguishes a superseded acknowledgement from an applied change', async () => {
      installTransport(answer({ session_id: 's1', updated_at: 1, superseded: true }));
      await expect(putSavedSession('clerk-token', 's1', body, { device: 'device-1', rev: 1 })).resolves.toEqual({
        session_id: 's1',
        updated_at: 1, superseded: true,
      });
      installTransport(answer({ deleted: false, superseded: true }));
      await expect(deleteSavedSession('clerk-token', 's1', { device: 'device-1', rev: 1 })).resolves.toEqual({
        deleted: false, superseded: true,
      });
      installTransport(answer({ deleted_count: 0, superseded: true }));
      await expect(deleteSavedSessions('clerk-token')).resolves.toEqual({ deleted_count: 0, superseded: true });
      installTransport(answer({ deleted_count: 0, superseded: 'false' }));
      await expect(deleteSavedSessions('clerk-token')).rejects.toThrow('acknowledgement');
    });

    it.each([
      ['an acknowledgement including the current write', { device: 'device-1', rev: 2, ackThrough: 2 }],
      ['a blank device', { device: ' ', rev: 1 }],
      ['a device over 64 characters', { device: 'x'.repeat(65), rev: 1 }],
      ['a device that is not text', { device: 7 as unknown as string, rev: 1 }],
      ['a rev of 0', { device: 'device-1', rev: 0 }],
      ['a fractional rev', { device: 'device-1', rev: 1.5 }],
      ['an unsafe rev', { device: 'device-1', rev: Number.MAX_SAFE_INTEGER + 1 }],
      ['a rev that is not a number', { device: 'device-1', rev: '1' as unknown as number }],
    ])('refuses to send %s as a write revision', async (_, revision) => {
      const { transport } = installTransport(answer({}));
      await expect(putSavedSession('clerk-token', 's1', body, revision)).rejects.toThrow('putSavedSession requires');
      await expect(deleteSavedSession('clerk-token', 's1', revision)).rejects.toThrow('deleteSavedSession requires');
      await expect(deleteSavedSessions('clerk-token', 'Meet', revision)).rejects.toThrow('deleteSavedSessions requires');
      expect(transport).not.toHaveBeenCalled();
    });

    it('does not read a malformed delete acknowledgement as success', async () => {
      installTransport(answer({}));
      await expect(deleteSavedSession('clerk-token', 's1')).rejects.toThrow('deleteSavedSession');
      installTransport(answer({ deleted: 'true' }));
      await expect(deleteSavedSession('clerk-token', 's1')).rejects.toThrow('deleteSavedSession');
      installTransport(answer(null));
      await expect(deleteSavedSession('clerk-token', 's1')).rejects.toThrow('expected an object response');
      installTransport(answer({ error: 'nope' }));
      await expect(deleteSavedSessions('clerk-token', 'Meet')).rejects.toThrow('deleteSavedSessions');
      installTransport(answer({ deleted_count: '4' }));
      await expect(deleteSavedSessions('clerk-token')).rejects.toThrow('deleteSavedSessions');
      installTransport(answer({ deleted_count: -1 }));
      await expect(deleteSavedSessions('clerk-token')).rejects.toThrow('deleteSavedSessions');
      installTransport(answer([]));
      await expect(deleteSavedSessions('clerk-token')).rejects.toThrow('expected an object response');
    });

    it('sets the auto-unsave preference and validates the echoed flag', async () => {
      const { lastCall } = installTransport(answer({ auto_unsave_started_sessions: true }));
      await expect(patchAutoUnsavePreference('clerk-token', true)).resolves.toEqual({
        auto_unsave_started_sessions: true,
      });
      expect(lastCall()).toEqual({
        path: '/users/me/preferences/auto-unsave',
        fn: 'users:setAutoUnsave',
        kind: 'mutation',
        token: 'clerk-token',
        args: { enabled: true },
      });

      installTransport(answer({ auto_unsave_started_sessions: 'true' }));
      await expect(patchAutoUnsavePreference('clerk-token', true)).rejects.toThrow('expected a boolean');
      installTransport(answer({ enabled: true }));
      await expect(patchAutoUnsavePreference('clerk-token', true)).rejects.toThrow('missing fields');
    });
  });

  it('rejects search results that are not an array', async () => {
    installTransport(answer({
      matched_name: null,
      suggestions: ['A'],
      results: { bad: true },
    }));
    await expect(searchApi('A')).rejects.toThrow('/search.results expected an array response');
  });

  it('rejects search suggestions that are not all strings', async () => {
    installTransport(answer({ matched_name: null, suggestions: ['A', 1], results: [] }));
    await expect(searchApi('A')).rejects.toThrow('/search.suggestions expected a string array response');
  });

  it('rejects an object where a row array query is expected', async () => {
    installTransport(answer({ rows: [] }));
    await expect(fetchApiRecords()).rejects.toThrow('/data/records expected an array response');
  });

  it('accepts an empty row array', async () => {
    installTransport(answer([]));
    await expect(fetchApiRecords()).resolves.toEqual([]);
  });

  it('rejects an array where a single object is expected', async () => {
    installTransport(answer([]));
    await expect(fetchApiClubMeetStats('Club A', 'Test Meet')).rejects.toThrow(
      '/clubs/meet-stats expected an object response',
    );
  });
});

describe('JSON text answers', () => {
  const scheduleRow = {
    date: '2026-06-20',
    platform: 'Red',
    session_id: 1,
    start_time: '09:00:00',
    weigh_in_time: '07:00:00',
    weight_class: '60kg',
  };
  const recordRow = {
    age_category: 'Senior',
    gender: 'Men',
    weight_class: '89kg',
    record_type: 'USAW',
    snatch_record: 170,
    cj_record: 210,
    total_record: 380,
  };

  function textRevalidating(answered: unknown) {
    return installTransport((call) =>
      call.args.ifNoneMatch === '"t1"' ? { etag: '"t1"' } : taggedAnswer(answered, '"t1"'),
    );
  }

  it.each<[string, () => Promise<unknown>, string, unknown, unknown]>([
    ['fetchApiMeets', () => fetchApiMeets(), 'meets:list', [meetRow('Meet A')], [{ name: 'Meet A', venue: { name: 'Hall' } }]],
    ['fetchApiMeetByName', () => fetchApiMeetByName('Meet A'), 'meets:details', meetRow('Meet A'), { name: 'Meet A' }],
    [
      'fetchApiSchedule',
      () => fetchApiSchedule('Meet A'),
      'meets:schedule',
      [scheduleRow],
      [{ fullDate: '2026-06-20', sessions: [{ number: 1, startTime: '9:00 AM' }] }],
    ],
    ['fetchApiRecords', () => fetchApiRecords(), 'reference:records', [recordRow], [recordRow]],
    [
      'fetchApiStandardsTagged',
      () => freshAnswer(fetchApiStandardsTagged(null)),
      'reference:standards',
      [{ age_category: 'Senior', gender: 'Men', weight_class: '89kg', standard_a: 300, standard_b: 280 }],
      [{ standard_a: 300, standard_b: 280 }],
    ],
    [
      'fetchApiQualifyingTotalsTagged',
      () => freshAnswer(fetchApiQualifyingTotalsTagged(null)),
      'reference:qualifyingTotals',
      [{ event_name: 'Nationals', age_category: 'Senior', gender: 'Men', weight_class: '89kg', qualifying_total: 300 }],
      [{ event_name: 'Nationals', qualifying_total: 300 }],
    ],
    [
      'fetchApiIntlRankingsTagged',
      () => freshAnswer(fetchApiIntlRankingsTagged(null)),
      'reference:intlRankings',
      [{ meet: 'Worlds', ranking: 1, name: 'Athlete A', weight_class: '89kg', total: 380, percent_a: 101.5, gender: 'Men', age_category: 'Senior' }],
      [{ meet: 'Worlds', total: 380 }],
    ],
    [
      'fetchApiNationalRankingsTagged',
      () => freshAnswer(fetchApiNationalRankingsTagged(null, 'USAW', 'Senior 89')),
      'reference:nationalRankings',
      [{ rank: 1, name: 'Athlete A', total: 380 }],
      [{ rank: 1, name: 'Athlete A', total: 380 }],
    ],
    [
      'fetchApiWsoRecordsTagged',
      () => freshAnswer(fetchApiWsoRecordsTagged(null, 'Ohio', 'Senior', 'Men')),
      'reference:wsoRecords',
      [{ wso: 'Ohio', age_category: 'Senior', gender: 'Men', weight_class: '89kg', snatch_record: 150, cj_record: 190, total_record: 340 }],
      [{ wso: 'Ohio', total_record: 340 }],
    ],
    [
      'fetchApiAdaptiveRecords',
      () => fetchApiAdaptiveRecords('Men'),
      'reference:adaptiveRecords',
      [{ weight_class: '71kg', snatch: 60, cj: 80, total: 140 }],
      [{ weight_class: '71kg', total: 140 }],
    ],
    ['fetchApiWsoListTagged', () => freshAnswer(fetchApiWsoListTagged(null)), 'reference:wsoList', ['Ohio', 'Carolina'], ['Ohio', 'Carolina']],
    ['fetchApiWsoAgeGroups', () => fetchApiWsoAgeGroups('Ohio'), 'reference:wsoAgeGroups', ['Senior'], ['Senior']],
    ['fetchApiClubNamesTagged', () => freshAnswer(fetchApiClubNamesTagged(null)), 'reference:clubs', ['Club A', 'Café Club'], ['Club A', 'Café Club']],
  ])('%s decodes a tagged answer and reuses it when the tag comes back alone', async (_name, invoke, fn, body, expected) => {
    const { dataCalls } = textRevalidating(body);

    const first = await invoke();
    const second = await invoke();

    expect(first).toMatchObject(expected as object);
    expect(second).toEqual(first);
    expect(dataCalls().map((call) => [call.fn, call.args.ifNoneMatch])).toEqual([
      [fn, undefined],
      [fn, '"t1"'],
    ]);
  });

  it.each<[string, () => Promise<unknown>, unknown[], unknown]>([
    ['fetchApiAthletes', () => fetchApiAthletes('Test Meet' as never), [athleteRow], [{ name: 'Athlete A', entryTotal: 250 }]],
    [
      'fetchApiAthletesWithSession',
      () => fetchApiAthletesWithSession('Test Meet' as never, 2, 'blue'),
      [athleteRow, { ...athleteRow, member_id: '2', name: 'Athlete B', session_platform: 'Gold' }],
      [{ name: 'Athlete A', session: { number: 2, platform: 'Blue' } }],
    ],
    ['fetchApiResultsByNames', () => fetchApiResultsByNames(['Athlete A']), [resultRow], [{ event_id: 'e1', total: 220 }]],
    ['fetchApiRecentResultsByNames', () => fetchApiRecentResultsByNames(['Athlete A'], '2024-01-01'), [resultRow], [{ event_id: 'e1', snatch2: 0 }]],
  ])('%s decodes a { json } answer and refuses a plain array', async (_name, invoke, rows, expected) => {
    installTransport(() => ({ json: JSON.stringify(rows) }));
    const fromText = await invoke();
    expect(fromText).toMatchObject(expected as object);
    expect(fromText).toHaveLength((expected as unknown[]).length);

    installTransport(() => rows);
    await expect(invoke()).rejects.toThrow(/returned a non-text json field|expected an object response/);
  });

  it.each<[string, () => Promise<unknown>, string, (json: unknown) => unknown]>([
    ['fetchApiAthletes', () => fetchApiAthletes('Test Meet' as never), '/meets/athletes', (json) => ({ json })],
    ['fetchApiAthletesWithSession', () => fetchApiAthletesWithSession('Test Meet' as never, 2, 'Blue'), '/meets/athletes-sessions', (json) => ({ json })],
    ['fetchApiResultsByNames', () => fetchApiResultsByNames(['Athlete A']), '/lifting-results/by-names', (json) => ({ json })],
    ['fetchApiRecentResultsByNames', () => fetchApiRecentResultsByNames(['Athlete A']), '/lifting-results/recent', (json) => ({ json })],
    ['fetchApiRecords', () => fetchApiRecords(), '/data/records', (json) => ({ etag: '"t1"', json })],
    ['fetchApiMeets', () => fetchApiMeets(), '/meets', (json) => ({ etag: '"t1"', json })],
    ['fetchApiMeetPackageConditional', () => fetchApiMeetPackageConditional('Test Meet' as never), '/meets/package', (json) => ({ etag: '"t1"', json })],
  ])('%s names its path when the JSON text is empty, unparseable or not text', async (_name, invoke, path, wrap) => {
    installTransport(() => wrap(''));
    await expect(invoke()).rejects.toThrow(`${path} returned an empty body`);

    installTransport(() => wrap('{"rows": ['));
    await expect(invoke()).rejects.toThrow(`${path} returned invalid JSON`);

    installTransport(() => wrap(null));
    await expect(invoke()).rejects.toThrow(`${path} returned a non-text json field`);
  });

  it('remembers nothing from a text answer that failed to decode', async () => {
    const { sentTag } = queueTransport([
      { etag: '"bad"', json: '[{' },
      { etag: '"t1"', json: JSON.stringify([recordRow]) },
    ]);

    await expect(fetchApiRecords()).rejects.toThrow('/data/records returned invalid JSON');
    await expect(fetchApiRecords()).resolves.toEqual([recordRow]);
    expect(sentTag(1)).toBeUndefined();
  });

  it('still fails an array endpoint whose JSON text is not an array', async () => {
    installTransport(() => ({ json: '{"rows":[]}' }));
    await expect(fetchApiResultsByNames(['Athlete A'])).rejects.toThrow(
      '/lifting-results/by-names expected an array response',
    );
    await expect(fetchApiAthletes('Test Meet' as never)).rejects.toThrow(
      '/meets/athletes expected an array response',
    );

    installTransport(() => ({ etag: '"t1"', json: '{"rows":[]}' }));
    await expect(fetchApiRecords()).rejects.toThrow('/data/records expected an array response');
    await expect(fetchApiMeets()).rejects.toThrow('/meets expected an array response');

    installTransport(() => ({ etag: '"t1"', json: 'null' }));
    await expect(fetchApiMeetPackageConditional('Test Meet' as never)).rejects.toThrow(
      '/meets/package expected an object response',
    );
  });

});

describe('premium reads and the access pass', () => {
  const refusingReadsWithoutAPass = (call: ApiCall) => {
    if (call.args.pass === undefined) throw apiFailure(401, { error: 'access pass required' });
    return { etag: '"r1"', json: '[]' };
  };

  it('carry the pass on premium queries only, as their `pass` argument', async () => {
    const { dataCalls } = installTransport(() => ({ etag: '"r1"', json: '[]' }));
    setAccessPassSource(async () => ({ pass: 'p1', rotatesAt: Date.now() + 60_000 }));
    clearHttpValidatorCache();
    await fetchApiRecords();
    await fetchApiSchedule('Spring Open' as never).catch(() => {});
    expect(dataCalls().map((call) => [call.fn, call.args.pass, call.token])).toEqual([
      ['reference:records', 'p1', undefined],
      ['meets:schedule', undefined, undefined],
    ]);
  });

  it('sends a refused read once more with a new pass', async () => {
    const passes = ['old', 'new'];
    setAccessPassSource(async () => ({ pass: passes.shift() ?? 'none', rotatesAt: Date.now() + 60_000 }));
    const { dataCalls } = installTransport((call) => {
      if (call.args.pass === 'old') throw new TransportRequestError('query failed with 403', 403, '{"status":403,"error":"access pass expired"}');
      return { etag: '"r1"', json: '[]' };
    });
    await expect(fetchApiRecords()).resolves.toEqual([]);
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['old', 'new']);
  });

  it('does not share a pending paid read or its late answer across accounts', async () => {
    const started = deferred<void>();
    const reply = deferred<unknown>();
    const { dataCalls } = installTransport((call) => {
      if (call.args.pass !== 'first') return answer([])(call);
      started.resolve();
      return reply.promise;
    });
    setAccessPassSource(async () => ({ pass: 'first', rotatesAt: Date.now() + 60_000 }));
    const previous = fetchApiRecords();
    await started.promise;
    setAccessPassSource(async () => ({ pass: 'second', rotatesAt: Date.now() + 60_000 }));
    const current = fetchApiRecords();
    reply.resolve({ etag: '"old"', json: '[]' });
    await expect(previous).rejects.toEqual(new TypeError('Network request failed'));
    await expect(current).resolves.toEqual([]);
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['first', 'second']);
  });

  it('treats pending verification during rotation as temporary and uses the first confirmed pass', async () => {
    let state = 'old';
    setAccessPassSource(() => loadAccessPass(async () => 'token'));
    const { dataCalls } = installTransport((call) => {
      if (call.fn === 'accessPass:pass') {
        if (state === 'pending') throw apiFailure(403);
        return { pass: state, rotatesAt: Date.now() + 60_000 };
      }
      if (call.fn === 'entitlements:refresh') throw apiFailure(503);
      if (call.args.pass === 'old') {
        state = 'pending';
        throw apiFailure(403);
      }
      return answer([])(call);
    });
    await expect(fetchApiRecords()).rejects.toThrow("MeetCal couldn't check your subscription right now");
    state = 'confirmed';
    await expect(fetchApiRecords()).resolves.toEqual([]);
    expect(dataCalls().filter((call) => call.fn === 'reference:records').map((call) => call.args.pass)).toEqual(['old', 'confirmed']);
  });

  it('fails a refused read without sending it again when the source gives the refused pass back', async () => {
    setAccessPassSource(async () => ({ pass: 'old', rotatesAt: Date.now() + 60_000 }));
    const { dataCalls } = installTransport(() => {
      throw new TransportRequestError('query failed with 403', 403, '{"status":403,"error":"access pass expired"}');
    });
    await expect(fetchApiRecords()).rejects.toMatchObject({ name: 'MeetCalApiError', status: 403 });
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['old']);
  });

  it("keeps the server's refusal when no other pass can be had", async () => {
    const passes = [{ pass: 'old', rotatesAt: Date.now() + 60_000 }, null];
    setAccessPassSource(async () => passes.shift() ?? null);
    const { dataCalls } = installTransport(() => {
      throw new TransportRequestError('query failed with 403', 403, '{"status":403,"error":"access pass expired"}');
    });
    await expect(fetchApiRecords()).rejects.toMatchObject({ name: 'MeetCalApiError', status: 403, body: '{"status":403,"error":"access pass expired"}' });
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['old']);
  });

  it('asks for no pass when the read is public', async () => {
    const source = jest.fn(async () => ({ pass: 'p1', rotatesAt: Date.now() + 60_000 }));
    setAccessPassSource(source);
    installTransport(() => []);
    await request({ path: '/schedule', fn: 'meets:schedule', kind: 'query', args: {} });
    expect(source).not.toHaveBeenCalled();
  });

  it("asks for no pass when a premium query carries the caller's own token", async () => {
    const source = jest.fn(async () => ({ pass: 'p1', rotatesAt: Date.now() + 60_000 }));
    setAccessPassSource(source);
    const { dataCalls } = installTransport(() => ({ etag: '"r1"', json: '[]' }));
    await request({ path: '/records', fn: 'reference:records', kind: 'query', args: {}, token: 'clerk-token' });
    expect(source).not.toHaveBeenCalled();
    expect(dataCalls().map((call) => [call.args.pass, call.token])).toEqual([[undefined, 'clerk-token']]);
  });

  it('counts every request it sends, a read sent again included', async () => {
    const passes = ['old', 'new'];
    setAccessPassSource(async () => ({ pass: passes.shift() ?? 'none', rotatesAt: Date.now() + 60_000 }));
    installTransport((call) => {
      if (call.args.pass === 'old') throw new TransportRequestError('query failed with 403', 403, '{"status":403,"error":"access pass expired"}');
      return { etag: '"r1"', json: '[]' };
    });
    const before = apiRequestsStarted();
    await fetchApiRecords();
    expect(apiRequestsStarted() - before).toBe(2);
  });

  it.each([7_000, 10_000])('waits %i ms for a slow first pass and sends the read once, with it', async (passTakesMs) => {
    jest.useFakeTimers();
    const slow = deferred<{ pass: string; rotatesAt: number }>();
    const source = jest.fn(() => slow.promise);
    setAccessPassSource(source);
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    const read = fetchApiRecords();
    await jest.advanceTimersByTimeAsync(passTakesMs);
    expect(dataCalls()).toEqual([]);
    slow.resolve({ pass: 'late', rotatesAt: Date.now() + 60_000 });
    await expect(read).resolves.toEqual([]);
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['late']);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it('asks for the pass again right after a failed fetch, and sends the read once with it', async () => {
    const source = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ pass: 'second', rotatesAt: Date.now() + 60_000 });
    setAccessPassSource(source);
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    await expect(fetchApiRecords()).resolves.toEqual([]);
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['second']);
  });

  it.each<[string, () => Promise<never>]>([
    ['cannot reach the server', () => Promise.reject(new Error('Network request failed'))],
    ['never answers', never],
  ])("fails a subscriber's read as a connection failure when the pass fetch %s", async (_how, source) => {
    jest.useFakeTimers();
    setAccessPassSource(source);
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    const read = expect(fetchApiRecords()).rejects.toEqual(new TypeError('Network request failed'));
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_TIMEOUT_MS + ACCESS_PASS_LAST_WAIT_MS);
    await read;
    expect(dataCalls()).toEqual([]);
  });

  it.each<[string, (fn: string) => Promise<unknown>]>([
    ['the pass query keeps answering 503 slowly', () => failingAfter(2500, 503)],
    ['the subscription check never answers', (fn) => (fn === 'accessPass:pass' ? failingAfter(1500, 403) : never())],
  ])('says the subscription could not be checked when a held pass is refused and %s', async (_how, check) => {
    jest.useFakeTimers();
    let holdsPass = false;
    installTransport(
      (call) => {
        if (call.fn !== 'reference:records') return holdsPass ? check(call.fn) : { pass: 'held', rotatesAt: Date.now() + 86_400_000 };
        if (holdsPass) throw apiFailure(403);
        return { etag: '"r1"', json: '[]' };
      },
      undefined,
      { retryReads: true },
    );
    setAccessPassSource(() => loadAccessPass(async () => 'clerk-token'));
    await fetchApiRecords();
    holdsPass = true;
    const read = expect(fetchApiRecords()).rejects.toBeInstanceOf(SubscriptionUnchecked);
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_LAST_WAIT_MS);
    await read;
  });

  it('asks again at the first retry after a check that never answered', async () => {
    jest.useFakeTimers();
    let isHealthy = false;
    const { dataCalls } = installTransport((call) => {
      if (call.fn === 'reference:records') return { etag: '"r1"', json: '[]' };
      if (isHealthy) return { pass: 'fresh', rotatesAt: Date.now() + 86_400_000 };
      return call.fn === 'accessPass:pass' ? failingAfter(500, 403) : never();
    });
    setAccessPassSource(() => loadAccessPass(async () => 'clerk-token'));
    const read = expect(fetchApiRecords()).rejects.toBeInstanceOf(SubscriptionUnchecked);
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_TIMEOUT_MS + ACCESS_PASS_LAST_WAIT_MS);
    await read;
    isHealthy = true;
    await expect(fetchApiRecords()).resolves.toEqual([]);
    expect(dataCalls().at(-1)?.args.pass).toBe('fresh');
  });

  it("does not explain an account's read with the last account's late answer", async () => {
    jest.useFakeTimers();
    const lastToken = deferred<string>();
    const { dataCalls } = installTransport((call) => (call.token === 'last-token' ? Promise.reject(apiFailure(503)) : never()));
    setAccessPassSource(() => loadAccessPass(() => lastToken.promise));
    void fetchApiRecords().catch(() => {});
    await jest.advanceTimersByTimeAsync(200);
    setAccessPassSource(null);
    setAccessPassSource(() => loadAccessPass(async () => 'next-token'));
    const read = expect(fetchApiRecords()).rejects.toEqual(new TypeError('Network request failed'));
    lastToken.resolve('last-token');
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_TIMEOUT_MS + ACCESS_PASS_LAST_WAIT_MS);
    await read;
    expect(dataCalls().some((call) => call.token === 'last-token')).toBe(false);
  });

  it('blames the connection when the phone loses it during a check', async () => {
    jest.useFakeTimers();
    installTransport((call) => (call.fn === 'accessPass:pass' ? failingAfter(300, 403) : never()));
    setAccessPassSource(() => loadAccessPass(async () => 'clerk-token'));
    const read = expect(fetchApiRecords()).rejects.toEqual(new TypeError('Network request failed'));
    await jest.advanceTimersByTimeAsync(5000);
    setConnected(false);
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_LAST_WAIT_MS);
    await read;
    setConnected(true);
  });

  it('never sends a read the server gives no pass for, and fails it as the server would have', async () => {
    setAccessPassSource(async () => null);
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    const error: unknown = await fetchApiRecords().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MeetCalApiError);
    if (!(error instanceof MeetCalApiError)) return;
    expect(error.status).toBe(401);
    expect(JSON.parse(error.body)).toEqual({ status: 401, error: 'access pass required' });
    expect(dataCalls()).toEqual([]);
  });

  const refusedLocally = { status: 401, body: JSON.stringify({ status: 401, error: 'access pass required' }) };

  it('refuses a free or signed-out read at once, as the server did, and still sends name suggestions', async () => {
    setAccessPassSource(null);
    const { dataCalls } = installTransport((call) =>
      call.fn === 'results:search' ? { names: [], suggestions: [] } : refusingReadsWithoutAPass(call),
    );
    jest.useFakeTimers();
    await expect(fetchApiRecords()).rejects.toMatchObject(refusedLocally);
    expect(dataCalls()).toEqual([]);
    await searchApi('Ada').catch(() => {});
    expect(dataCalls().map((call) => call.fn)).toEqual(['results:search']);
  });

  it('holds a read made before the app knows who is reading, then sends it once with the pass', async () => {
    jest.useFakeTimers();
    resetAccessPassSourceForTests();
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    const read = fetchApiRecords();
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_READY_TIMEOUT_MS - 1);
    expect(dataCalls()).toEqual([]);
    setAccessPassSource(async () => ({ pass: 'p1', rotatesAt: Date.now() + 60_000 }));
    await expect(read).resolves.toEqual([]);
    expect(dataCalls().map((call) => call.args.pass)).toEqual(['p1']);
  });

  it('refuses a held read as soon as the app decides the reader is free', async () => {
    jest.useFakeTimers();
    resetAccessPassSourceForTests();
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    const read = expect(fetchApiRecords()).rejects.toMatchObject(refusedLocally);
    await jest.advanceTimersByTimeAsync(10);
    setAccessPassSource(null);
    await read;
    expect(dataCalls()).toEqual([]);
  });

  it('gives up on a source that never comes after one wait', async () => {
    jest.useFakeTimers();
    resetAccessPassSourceForTests();
    const { dataCalls } = installTransport(refusingReadsWithoutAPass);
    const read = expect(fetchApiRecords()).rejects.toMatchObject(refusedLocally);
    await jest.advanceTimersByTimeAsync(ACCESS_PASS_READY_TIMEOUT_MS);
    await read;
    expect(dataCalls()).toEqual([]);
  });

  it('gets the pass with the Clerk token, and checks its shape', async () => {
    const { lastCall } = installTransport(() => ({ pass: 'p1', rotatesAt: 5 }));
    await expect(fetchAccessPass('clerk-token')).resolves.toEqual({ pass: 'p1', rotatesAt: 5 });
    expect(lastCall()).toMatchObject({ fn: 'accessPass:pass', kind: 'query', token: 'clerk-token' });
    installTransport(() => ({ pass: '', rotatesAt: 5 }));
    await expect(fetchAccessPass('clerk-token')).rejects.toThrow('non-empty string');
  });

  it('asks the server to check the subscription with the Clerk token', async () => {
    const { lastCall } = installTransport(() => ({ active: true }));
    await expect(refreshServerEntitlement('clerk-token')).resolves.toEqual({ active: true });
    expect(lastCall()).toMatchObject({ fn: 'entitlements:refresh', kind: 'action', token: 'clerk-token' });
    installTransport(() => ({ active: 'yes' }));
    await expect(refreshServerEntitlement('clerk-token')).rejects.toThrow('expected a boolean');
  });

  it("issues Siri's token with the Clerk token, and checks its shape", async () => {
    const { lastCall } = installTransport(() => ({ token: 'jwt', tokenId: 't1', expiresAt: 9 }));
    await expect(issueSiriToken('clerk-token')).resolves.toEqual({ token: 'jwt', tokenId: 't1', expiresAt: 9 });
    expect(lastCall()).toMatchObject({ fn: 'apiTokens:issue', kind: 'action', token: 'clerk-token', args: { client: 'siri' } });
    installTransport(() => ({ token: 'jwt', tokenId: '', expiresAt: 9 }));
    await expect(issueSiriToken('clerk-token')).rejects.toThrow('tokenId expected a non-empty string');
    await expect(issueSiriToken('')).rejects.toThrow('requires an auth token');
  });

  it('ends a token with the token itself', async () => {
    const { lastCall } = installTransport(() => null);
    await revokeApiToken('jwt');
    expect(lastCall()).toMatchObject({ fn: 'apiTokens:revoke', kind: 'mutation', token: 'jwt', args: {} });
  });
});
