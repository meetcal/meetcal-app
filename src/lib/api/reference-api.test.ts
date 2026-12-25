import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { fetchApiAdaptiveRecords, fetchApiIntlRankingsTagged, fetchApiNationalRankingsTagged, fetchApiQualifyingTotalsTagged, fetchApiRecords, fetchApiStandardsTagged, fetchApiWsoListTagged, fetchApiWsoRecordsTagged } from '@/lib/api/reference-api';
import { fetchApiMeetByName, fetchApiMeets, fetchApiSchedule } from '@/lib/api/meets-api';
import { fetchApiClubNamesTagged } from '@/lib/api/clubs-api';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import { callQuery, taggedAnswer } from '@/test-support/json-transport-stub';
import { installTransport, queueTransport } from '@/test-support/recording-transport';
import { setApiTransportForTests, type ApiCall } from './transport';
import { itemAt } from '@/test-support/checked-access';
import { subscribeTestUser } from '@/test-support/subscriber';
import { freshAnswer } from '@/test-support/fresh-answer';

beforeEach(subscribeTestUser);

beforeEach(() => {
  resetServerClockForTests();
  clearHttpValidatorCache();
  jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  setApiTransportForTests(null);
  resetServerClockForTests();
  clearHttpValidatorCache();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('conditional reads for reference data', () => {
  const recordRow = (overrides: Record<string, unknown> = {}) => ({
    age_category: 'Senior',
    gender: 'Men',
    weight_class: '89kg',
    record_type: 'USAW',
    snatch_record: 170,
    cj_record: 210,
    total_record: 380,
    ...overrides,
  });

  it('answers a bodiless reply with the stored rows, checked again', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer([recordRow()], '"r1"'),
      { etag: '"r1"' },
    ]);

    const first = await fetchApiRecords();
    const second = await fetchApiRecords();

    expect(sentTag(0)).toBeUndefined();
    expect(sentTag(1)).toBe('"r1"');
    expect(second).toEqual(first);
    expect(second).toEqual([recordRow()]);
  });

  it('hands out frozen rows, so a caller cannot rewrite what the next unchanged answer returns', async () => {
    queueTransport([
      taggedAnswer([recordRow()], '"r1"'),
      { etag: '"r1"' },
    ]);

    const rows = await fetchApiRecords();
    expect(Object.isFrozen(rows)).toBe(true);
    expect(Object.isFrozen(rows[0])).toBe(true);
    try {
      (rows[0] as { total_record: number | null }).total_record = 1;
    } catch {
    }
    expect(itemAt(rows, 0).total_record).toBe(380);
    await expect(fetchApiRecords()).resolves.toEqual([recordRow()]);
  });

  it.each([
    ['fetchApiStandardsTagged', fetchApiStandardsTagged],
    ['fetchApiQualifyingTotalsTagged', fetchApiQualifyingTotalsTagged],
    ['fetchApiIntlRankingsTagged', fetchApiIntlRankingsTagged],
    ['fetchApiNationalRankingsTagged', (tag: string | null) => fetchApiNationalRankingsTagged(tag, 'USAW', 'Senior 89')],
    ['fetchApiWsoRecordsTagged', (tag: string | null) => fetchApiWsoRecordsTagged(tag, 'Ohio')],
    ['fetchApiWsoListTagged', fetchApiWsoListTagged],
    ['fetchApiClubNamesTagged', fetchApiClubNamesTagged],
  ])('%s sends the tag of a stored copy, and says to keep the copy when nothing changed', async (_name, read) => {
    const { sentTag, dataCalls } = queueTransport([{ etag: '"stored"' }]);

    await expect(read('"stored"')).resolves.toEqual({ status: 'unchanged', tag: '"stored"' });
    expect(sentTag(0)).toBe('"stored"');
    expect(dataCalls()).toHaveLength(1);
  });

  it('returns a fresh copy of a cached string list on every call', async () => {
    queueTransport([
      taggedAnswer(['Ohio', 'Carolina'], '"w1"'),
      { etag: '"w1"' },
    ]);

    const first = await freshAnswer(fetchApiWsoListTagged(null));
    first.sort();
    first.push('Mutated');
    await expect(freshAnswer(fetchApiWsoListTagged(null))).resolves.toEqual(['Ohio', 'Carolina']);
  });

  it('replaces the remembered rows when the etag changes', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer([{ age_category: 'Senior', gender: 'Men', weight_class: '89kg', standard_a: 300, standard_b: 280 }], '"s1"'),
      taggedAnswer([{ age_category: 'Senior', gender: 'Men', weight_class: '89kg', standard_a: 310, standard_b: 290 }], '"s2"'),
      { etag: '"s2"' },
    ]);

    await freshAnswer(fetchApiStandardsTagged(null));
    await expect(freshAnswer(fetchApiStandardsTagged(null))).resolves.toMatchObject([{ standard_a: 310 }]);
    expect(sentTag(1)).toBe('"s1"');
    await expect(freshAnswer(fetchApiStandardsTagged(null))).resolves.toMatchObject([{ standard_a: 310 }]);
    expect(sentTag(2)).toBe('"s2"');
  });

  it('passes straight through when the query answers without an etag', async () => {
    const row = {
      meet: 'Worlds',
      ranking: 1,
      name: 'Athlete A',
      weight_class: '89kg',
      total: 380,
      percent_a: 101.5,
      gender: 'Men',
      age_category: 'Senior',
    };
    const { sentTag } = queueTransport([
      taggedAnswer([row], ''),
      taggedAnswer([{ ...row, total: 385 }], ''),
    ]);

    await expect(freshAnswer(fetchApiIntlRankingsTagged(null))).resolves.toEqual([row]);
    await expect(freshAnswer(fetchApiIntlRankingsTagged(null))).resolves.toEqual([{ ...row, total: 385 }]);
    expect(sentTag(0)).toBeUndefined();
    expect(sentTag(1)).toBeUndefined();
  });

  it('throws on a body that fails validation and caches nothing', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer({ error: 'wrapped' }, '"bad"'),
      taggedAnswer([], '"q1"'),
      taggedAnswer(['Club A', 7], '"c-bad"'),
      taggedAnswer(['Club A'], '"c1"'),
    ]);

    await expect(freshAnswer(fetchApiQualifyingTotalsTagged(null))).rejects.toThrow(
      '/data/qualifying-totals expected an array response',
    );
    await expect(freshAnswer(fetchApiQualifyingTotalsTagged(null))).resolves.toEqual([]);
    expect(sentTag(1)).toBeUndefined();

    await expect(freshAnswer(fetchApiClubNamesTagged(null))).rejects.toThrow('/clubs expected a string array response');
    await expect(freshAnswer(fetchApiClubNamesTagged(null))).resolves.toEqual(['Club A']);
    expect(sentTag(3)).toBeUndefined();
  });

  it('reads a wrong-typed column as null and skips a non-object row', async () => {
    queueTransport([
      taggedAnswer([
          { event_name: 'Nationals', age_category: 'Senior', gender: 'Men', weight_class: '89kg', qualifying_total: '300', extra: 1 },
          null,
          'row',
          [1, 2],
        ], '"q1"'),
    ]);

    await expect(freshAnswer(fetchApiQualifyingTotalsTagged(null))).resolves.toEqual([
      {
        event_name: 'Nationals',
        age_category: 'Senior',
        gender: 'Men',
        weight_class: '89kg',
        qualifying_total: null,
      },
    ]);
  });

  it('remembers each query variant under its own arguments', async () => {
    const { dataCalls } = installTransport((call) => {
      const key = [call.args.ageCategory ?? '', call.args.gender ?? '', call.args.wso ?? ''].join('|');
      const tag = `"${key}"`;
      if (call.args.ifNoneMatch === tag) return { etag: tag };
      return taggedAnswer([{ name: key, total: 1, weight_class: '71kg', snatch: 1, cj: 1 }], tag);
    });

    for (let pass = 0; pass < 2; pass += 1) {
      await expect(freshAnswer(fetchApiNationalRankingsTagged(null, 'USAW', 'Senior 89'))).resolves.toMatchObject([{ name: 'Senior 89||' }]);
      await expect(freshAnswer(fetchApiNationalRankingsTagged(null, 'USAW', 'Junior 89'))).resolves.toMatchObject([{ name: 'Junior 89||' }]);
      await expect(fetchApiAdaptiveRecords('Men', 'BWL')).resolves.toMatchObject([{ weight_class: '71kg' }]);
      await expect(fetchApiAdaptiveRecords('Women', 'BWL')).resolves.toMatchObject([{ weight_class: '71kg' }]);
      await expect(freshAnswer(fetchApiWsoRecordsTagged(null, 'Ohio', 'Senior', 'Men'))).resolves.toHaveLength(1);
    }

    const validators = dataCalls().map((call) => call.args.ifNoneMatch);
    expect(validators.slice(0, 5)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(validators.slice(5)).toEqual([
      '"Senior 89||"',
      '"Junior 89||"',
      '"|Men|"',
      '"|Women|"',
      '"Senior|Men|Ohio"',
    ]);
  });

  it('treats an omitted optional argument like an absent one', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer([], '"o1"'),
      { etag: '"o1"' },
    ]);

    await freshAnswer(fetchApiWsoRecordsTagged(null, 'Ohio'));
    await freshAnswer(fetchApiWsoRecordsTagged(null, 'Ohio', undefined, undefined));
    expect(sentTag(1)).toBe('"o1"');
  });

  it('keeps the meets tag through a session of reference-data browsing', async () => {
    jest.useFakeTimers({ now: new Date('2026-06-20T12:30:00.000Z') });
    const tagFor = (call: ApiCall) =>
      `"${call.fn}?${new URLSearchParams(callQuery(call)).toString()}"`;
    const { dataCalls, transport } = installTransport((call) => {
      const tag = tagFor(call);
      if (call.args.ifNoneMatch === tag) return { etag: tag };
      let body: unknown = [];
      if (call.fn === 'meets:list') body = [];
      else if (call.fn === 'meets:details') body = { name: 'M', start_date: '2026-06-20', end_date: '2026-06-21', time_zone: 'America/New_York' };
      else if (call.fn === 'reference:wsoList' || call.fn === 'reference:clubs') body = ['A'];
      return taggedAnswer(body, tag);
    });

    await fetchApiMeets();
    await fetchApiRecords();
    await freshAnswer(fetchApiStandardsTagged(null));
    await freshAnswer(fetchApiQualifyingTotalsTagged(null));
    await freshAnswer(fetchApiIntlRankingsTagged(null));
    await freshAnswer(fetchApiWsoListTagged(null));
    await freshAnswer(fetchApiClubNamesTagged(null));
    await fetchApiAdaptiveRecords('Men', 'BWL');
    await fetchApiAdaptiveRecords('Women', 'BWL');
    for (let i = 0; i < 8; i += 1) {
      await fetchApiMeetByName(`Meet ${i}`);
      await fetchApiSchedule(`Meet ${i}`);
    }
    for (let i = 0; i < 30; i += 1) {
      await freshAnswer(fetchApiNationalRankingsTagged(null, 'USAW', `Category ${i}`));
    }

    transport.mockClear();
    await fetchApiMeets();
    const meetsCall = itemAt(dataCalls(), 0);
    expect(meetsCall.fn).toBe('meets:list');
    expect(meetsCall.args.ifNoneMatch).toBe(tagFor(meetsCall));
  });
});
