import { MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { MEET_PACKAGE_INCLUDE, MEET_PACKAGE_TIMEOUT_MS } from '@/lib/api/meet-package-api';
import { REQUEST_INACTIVITY_TIMEOUT_MS } from '@/lib/api/network-policy';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { taggedAnswer } from '@/test-support/json-transport-stub';
import { answer, installTransport } from '@/test-support/recording-transport';
import { SUBSCRIBER_PASS, subscribeTestUser } from '@/test-support/subscriber';
import { athleteRow, PACKAGE_MEET, resultRow } from '@/test-support/wire-rows';
import { fetchApiMeetPackageConditional } from '@/test-support/promised';

describe('the meet package', () => {
  beforeEach(() => {
    subscribeTestUser();
    resetServerClockForTests();
  });

  afterEach(() => {
    setApiTransportForTests(null);
    resetServerClockForTests();
    jest.useRealTimers();
  });

  it('revalidates the meet package with ifNoneMatch and honours an answer without a body', async () => {
    const { lastCall } = installTransport(() => ({ etag: '"abc"' }));

    await expect(
      fetchApiMeetPackageConditional('Test Meet' as never, '2024-01-01', '"abc"'),
    ).resolves.toEqual({ status: 'not_modified' });
    expect(lastCall()).toEqual({
      path: '/meets/package',
      fn: 'meets:packageForMeet',
      kind: 'query',
      conditional: true,
      args: {
        meet: 'Test Meet',
        historyCutoffDate: '2024-01-01',
        include: ['year_bests'],
        ifNoneMatch: '"abc"',
        pass: SUBSCRIBER_PASS,
      },
    });
  });

  it('trusts a bodiless package answer only for the tag the caller holds', async () => {
    installTransport(() => ({ etag: '"other"' }));
    await expect(
      fetchApiMeetPackageConditional('Test Meet' as never, '2024-01-01', '"abc"'),
    ).rejects.toThrow('/meets/package answered without a body');
    await expect(
      fetchApiMeetPackageConditional('Test Meet' as never, '2024-01-01', null),
    ).rejects.toThrow('/meets/package answered without a body');

    installTransport(() => null);
    await expect(fetchApiMeetPackageConditional('Test Meet' as never)).rejects.toThrow(
      '/meets/package expected an object response',
    );
  });

  it('asks the package for the year-bests section only and tolerates the rest being absent', async () => {
    const { lastCall } = installTransport(answer({ meet: PACKAGE_MEET, schedule: [], athletes: [], meet_results: [] }));

    const fetched = await fetchApiMeetPackageConditional('Test Meet', '2024-01-01', null);
    expect(fetched.status).toBe('fresh');
    if (fetched.status === 'fresh') {
      expect(fetched.package).not.toHaveProperty('recent_results_by_name');
      expect(fetched.package).not.toHaveProperty('attempt_estimates');
      expect(fetched.package.year_bests_by_name).toBeUndefined();
    }
    expect(MEET_PACKAGE_INCLUDE).toEqual(['year_bests']);
    expect(lastCall().args.include).toEqual(['year_bests']);
    expect(lastCall().args.include).not.toBe(MEET_PACKAGE_INCLUDE);
  });

  it('returns the package and its etag on a fresh answer', async () => {
    const pkg = { meet: PACKAGE_MEET, schedule: [], athletes: [], meet_results: [] };
    const { lastCall } = installTransport(answer(pkg, '"def"'));

    await expect(
      fetchApiMeetPackageConditional('Test Meet' as never, '2024-01-01', null),
    ).resolves.toEqual({ status: 'fresh', etag: '"def"', package: pkg });
    expect(lastCall().args.ifNoneMatch).toBeUndefined();
  });

  it('turns the package year_bests list into the name-keyed map the app reads', async () => {
    const wire = {
      meet: PACKAGE_MEET,
      schedule: [],
      athletes: [],
      meet_results: [],
      year_bests: [
        { name: 'Andrés Álvarez', best_snatch: 95, best_cj: 110, best_total: 205 },
        { name: 'Athlete B', best_snatch: 0, best_cj: 0, best_total: 0 },
      ],
    };
    installTransport(answer(wire, '"pkg"'));

    const fetched = await fetchApiMeetPackageConditional('Test Meet' as never, '2024-01-01', null);

    if (fetched.status !== 'fresh') throw new Error('expected a fresh package');
    expect(fetched.etag).toBe('"pkg"');
    expect(fetched.package).toEqual({
      meet: PACKAGE_MEET,
      schedule: [],
      athletes: [],
      meet_results: [],
      year_bests_by_name: {
        'Andrés Álvarez': { best_snatch: 95, best_cj: 110, best_total: 205 },
        'Athlete B': { best_snatch: 0, best_cj: 0, best_total: 0 },
      },
    });
    expect('year_bests' in fetched.package).toBe(false);

    installTransport(answer({ ...wire, year_bests: [] }));
    const empty = await fetchApiMeetPackageConditional('Test Meet' as never);
    expect(empty.status === 'fresh' && empty.package.year_bests_by_name).toEqual({});
  });

  it.each<[string, unknown, string]>([
    ['not a list', { 'Athlete A': { best_snatch: 1, best_cj: 1, best_total: 2 } }, '/meets/package.year_bests expected an array response'],
    ['a row missing a best', [{ name: 'A', best_snatch: 1, best_cj: 1, best_total: 2 }, { name: 'B', best_snatch: 1, best_cj: 1 }], '/meets/package.year_bests[1] missing fields: best_total'],
    ['a row without a name', [{ best_snatch: 1, best_cj: 1, best_total: 2 }], '/meets/package.year_bests[0] missing fields: name'],
    ['a non-string name', [{ name: 7, best_snatch: 1, best_cj: 1, best_total: 2 }], '/meets/package.year_bests[0] has invalid name'],
    ['a non-object row', [null], '/meets/package.year_bests[0] expected an object response'],
  ])('rejects a package whose year_bests is %s', async (_case, yearBests, message) => {
    installTransport(answer({ meet: PACKAGE_MEET, schedule: [], athletes: [], meet_results: [], year_bests: yearBests }));

    await expect(fetchApiMeetPackageConditional('Test Meet' as never)).rejects.toThrow(message);
  });

  it('gives the package call its own, longer timeout', async () => {
    jest.useFakeTimers();
    installTransport(() => new Promise<never>(() => {}));
    let settled = false;
    const pending = fetchApiMeetPackageConditional('Test Meet' as never)
      .catch((error: unknown) => error)
      .finally(() => {
        settled = true;
      });

    await jest.advanceTimersByTimeAsync(REQUEST_INACTIVITY_TIMEOUT_MS);
    expect(settled).toBe(false);

    jest.advanceTimersByTime(MEET_PACKAGE_TIMEOUT_MS - REQUEST_INACTIVITY_TIMEOUT_MS);
    const failure = await pending;
    expect(failure).toBeInstanceOf(MeetCalApiTimeoutError);
    expect((failure as MeetCalApiTimeoutError).message).toBe(
      `GET /meets/package received nothing for ${MEET_PACKAGE_TIMEOUT_MS}ms`,
    );
    expect((failure as MeetCalApiTimeoutError).timeoutMs).toBe(MEET_PACKAGE_TIMEOUT_MS);
  });

  it('decodes a tagged package and answers not_modified for the stored tag', async () => {
    const wire = {
      meet: PACKAGE_MEET,
      schedule: [],
      athletes: [athleteRow],
      meet_results: [resultRow],
      year_bests: [{ name: 'Andrés Álvarez', best_snatch: 95, best_cj: 110, best_total: 205 }],
    };
    const { dataCalls } = installTransport((call) =>
      call.args.ifNoneMatch === '"t1"' ? { etag: '"t1"' } : taggedAnswer(wire, '"t1"'),
    );

    const first = await fetchApiMeetPackageConditional('Meet A' as never, '2024-01-01', null);
    if (first.status !== 'fresh') throw new Error('expected a fresh package');
    expect(first.etag).toBe('"t1"');
    const { year_bests: _wire, ...rest } = wire;
    expect(first.package).toEqual({
      ...rest,
      year_bests_by_name: { 'Andrés Álvarez': { best_snatch: 95, best_cj: 110, best_total: 205 } },
    });

    await expect(
      fetchApiMeetPackageConditional('Meet A' as never, '2024-01-01', first.etag),
    ).resolves.toEqual({ status: 'not_modified' });
    expect(dataCalls().map((call) => call.args.ifNoneMatch)).toEqual([undefined, '"t1"']);
  });

  it('coerces package year_bests values that are not finite numbers to 0, and parses numeric text', async () => {
    installTransport(
      answer({
        meet: PACKAGE_MEET,
        schedule: [],
        athletes: [],
        meet_results: [],
        year_bests: [
          { name: 'A', best_snatch: null, best_cj: '12', best_total: Number.NaN },
          { name: 'B', best_snatch: 'abc', best_cj: Number.POSITIVE_INFINITY, best_total: 7 },
          { name: 'C', best_snatch: ' ', best_cj: {}, best_total: '205.5' },
        ],
      }),
    );

    const fetched = await fetchApiMeetPackageConditional('Test Meet' as never);

    if (fetched.status !== 'fresh') throw new Error('expected a fresh package');
    expect(fetched.package.year_bests_by_name).toEqual({
      A: { best_snatch: 0, best_cj: 12, best_total: 0 },
      B: { best_snatch: 0, best_cj: 0, best_total: 7 },
      C: { best_snatch: 0, best_cj: 0, best_total: 205.5 },
    });
  });

  it('rejects meet packages whose collection fields are not arrays', async () => {
    installTransport(answer({
      meet: PACKAGE_MEET,
      schedule: [],
      athletes: { nope: true },
      meet_results: [],
    }));
    await expect(fetchApiMeetPackageConditional('Test Meet')).rejects.toThrow(
      '/meets/package.athletes expected an array response',
    );
  });

  it.each([
    [[{ date: '2026-06-20' }], '/meets/package.schedule[0].sessions expected an array response'],
    [['TBD'], '/meets/package.schedule[0] expected an object response'],
    [
      [{ date: '2026-06-20', sessions: [{ session_id: 1, platforms: 'Red' }] }],
      '/meets/package.schedule[0].sessions[0].platforms expected an array response',
    ],
    [
      [{ date: '2026-06-20', sessions: [{ session_id: 1, platforms: [null] }] }],
      '/meets/package.schedule[0].sessions[0].platforms[0] expected an object response',
    ],
  ])('rejects a meet package whose schedule is malformed, naming the field', async (schedule, message) => {
    installTransport(answer({ meet: PACKAGE_MEET, schedule, athletes: [], meet_results: [] }));
    await expect(fetchApiMeetPackageConditional('Test Meet')).rejects.toThrow(message);
  });
});
