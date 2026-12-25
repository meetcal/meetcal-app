import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { fetchApiMeetByName, fetchApiMeets, fetchApiSchedule } from '@/lib/api/meets-api';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import { MeetCalApiError } from '@/lib/api/meetcal-api';
import { HTTP_VALIDATOR_CACHE_LIMIT } from './http-cache';
import { taggedAnswer } from '@/test-support/json-transport-stub';
import { installTransport, queueTransport, type Reply } from '@/test-support/recording-transport';
import { setApiTransportForTests } from './transport';
import { meetRow } from '@/test-support/wire-rows';
import { itemAt } from '@/test-support/checked-access';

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

describe('conditional reads for meet queries', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-06-20T12:30:00.000Z') });
  });

  it('stores the etag from a full answer and answers a bodiless one with the remembered meets', async () => {
    const { sentTag, dataCalls } = queueTransport([
      taggedAnswer([meetRow('Meet A')], '"v1"'),
      { etag: '"v1"' },
    ]);

    const first = await fetchApiMeets();
    expect(sentTag(0)).toBeUndefined();

    const second = await fetchApiMeets();
    expect(sentTag(1)).toBe('"v1"');
    expect(dataCalls().every((call) => call.fn === 'meets:list' && call.conditional === true)).toBe(true);
    expect(second).toEqual(first);
    expect(itemAt(second, 0).name).toBe('Meet A');
    expect(second[0]).not.toBe(first[0]);
  });

  it('replaces the remembered body when the etag changes', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer([meetRow('Meet A')], '"v1"'),
      taggedAnswer([meetRow('Meet B')], '"v2"'),
      { etag: '"v2"' },
    ]);

    await fetchApiMeets();
    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet B' }]);
    expect(sentTag(1)).toBe('"v1"');
    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet B' }]);
    expect(sentTag(2)).toBe('"v2"');
  });

  it('revalidates meet details and schedule per query', async () => {
    const schedule = [
      {
        date: '2026-06-20',
        platform: 'red',
        session_id: 1,
        start_time: '09:00:00',
        weigh_in_time: '07:00:00',
        weight_class: '60kg',
      },
    ];
    const { dataCalls } = installTransport((call) => {
      const isSchedule = call.fn === 'meets:schedule';
      const tag = isSchedule ? '"s1"' : '"d1"';
      if (call.args.ifNoneMatch === tag) return { etag: tag };
      return taggedAnswer(isSchedule ? schedule : meetRow('Meet A'), tag);
    });

    const first = await fetchApiSchedule('Meet A');
    const second = await fetchApiSchedule('Meet A');
    expect(second).toEqual(first);
    expect(itemAt(second, 0).sessions[0]?.platforms[0]?.platform).toBe('Red');
    const details = await fetchApiMeetByName('Meet A');
    await expect(fetchApiMeetByName('Meet A')).resolves.toEqual(details);

    const validators = dataCalls().map((call) => [call.fn, call.args.ifNoneMatch]);
    expect(validators).toHaveLength(4);
    expect(validators).toEqual(
      expect.arrayContaining([
        ['meets:schedule', undefined],
        ['meets:details', undefined],
        ['meets:schedule', '"s1"'],
        ['meets:details', '"d1"'],
      ]),
    );
  });

  it('does not remember a body that failed shape validation', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer({ not: 'an array' }, '"bad"'),
      taggedAnswer([meetRow('Meet A')], '"v1"'),
    ]);

    await expect(fetchApiMeets()).rejects.toThrow('expected an array response');
    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet A' }]);
    expect(sentTag(1)).toBeUndefined();
  });

  it('does not remember a schedule with a row that has no usable date or session number', async () => {
    const row = { date: '2026-06-20', platform: 'red', session_id: 1, start_time: '09:00:00', weigh_in_time: '07:00:00', weight_class: '60kg' };
    const { sentTag } = queueTransport([
      taggedAnswer([row, { ...row, session_id: '2' }], '"bad"'),
      taggedAnswer([row], '"v1"'),
    ]);

    await expect(fetchApiSchedule('Meet A')).rejects.toThrow('/meets/schedule[1] has an invalid date or session_id');
    await expect(fetchApiSchedule('Meet A')).resolves.toMatchObject([{ fullDate: '2026-06-20' }]);
    expect(sentTag(1)).toBeUndefined();
  });

  it('keeps throwing on rejected calls and keeps the tag for next time', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer([meetRow('Meet A')], '"v1"'),
      { fail: 500 },
      { etag: '"v1"' },
    ]);

    await fetchApiMeets();
    const failure = await fetchApiMeets().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MeetCalApiError);
    expect((failure as MeetCalApiError).status).toBe(500);
    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet A' }]);
    expect(sentTag(2)).toBe('"v1"');
  });

  it('still returns 404 as null for meet details, and throws anything else', async () => {
    queueTransport([{ fail: 404 }]);
    await expect(fetchApiMeetByName('Gone Meet')).resolves.toBeNull();

    queueTransport([{ fail: 500 }]);
    const failure = await fetchApiMeetByName('Broken Meet').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MeetCalApiError);
    expect((failure as MeetCalApiError).status).toBe(500);
  });

  it('bounds the number of remembered queries', async () => {
    const replies: Reply[] = [];
    for (let i = 0; i <= HTTP_VALIDATOR_CACHE_LIMIT; i += 1) {
      replies.push(taggedAnswer(meetRow(`Meet ${i}`), `"d${i}"`));
    }
    replies.push(taggedAnswer(meetRow('Meet 0'), '"d0"'));
    const { sentTag } = queueTransport(replies);

    for (let i = 0; i <= HTTP_VALIDATOR_CACHE_LIMIT; i += 1) {
      await fetchApiMeetByName(`Meet ${i}`);
    }
    await expect(fetchApiMeetByName('Meet 0')).resolves.toMatchObject({ name: 'Meet 0' });
    expect(sentTag(HTTP_VALIDATOR_CACHE_LIMIT + 1)).toBeUndefined();
  });

  it('answers a bodiless reply from the entry read before the call, even if it was evicted in flight', async () => {
    let releaseFirst: (() => void) | undefined;
    installTransport(async (call) => {
      const name = String(call.args.meet);
      if (call.args.ifNoneMatch) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return { etag: call.args.ifNoneMatch };
      }
      return taggedAnswer(meetRow(name), `"${name}"`);
    });

    await fetchApiMeetByName('Meet 0');
    const pending = fetchApiMeetByName('Meet 0');
    for (let i = 1; i <= HTTP_VALIDATOR_CACHE_LIMIT; i += 1) {
      await fetchApiMeetByName(`Meet ${i}`);
    }
    expect(releaseFirst).toBeDefined();
    releaseFirst?.();
    await expect(pending).resolves.toMatchObject({ name: 'Meet 0' });
  });

  it('sends one request for identical reads in flight together, and answers each caller with it', async () => {
    let release: (() => void) | undefined;
    const { dataCalls } = installTransport(async (call) => {
      if (call.args.ifNoneMatch) return { etag: '"v1"' };
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return taggedAnswer([meetRow('Meet A')], '"v1"');
    });

    const first = fetchApiMeets();
    const second = fetchApiMeets();
    await Promise.resolve();
    release?.();
    await expect(first).resolves.toMatchObject([{ name: 'Meet A' }]);
    await expect(second).resolves.toMatchObject([{ name: 'Meet A' }]);
    expect(dataCalls()).toHaveLength(1);

    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet A' }]);
    expect(dataCalls()).toHaveLength(2);
    expect(itemAt(dataCalls(), 1).args.ifNoneMatch).toBe('"v1"');
  });

  it('fails every caller of a merged read that failed, and asks again on the next read', async () => {
    const { dataCalls } = queueTransport([{ fail: 503 }, taggedAnswer([meetRow('Meet A')], '"v1"')]);

    const results = await Promise.allSettled([fetchApiMeets(), fetchApiMeets()]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(dataCalls()).toHaveLength(1);
    await expect(fetchApiMeets()).resolves.toHaveLength(1);
    expect(dataCalls()).toHaveLength(2);
  });

  it('fails every caller of a merged read whose answer cannot be read, keeps no tag for it, and asks again', async () => {
    const { dataCalls, sentTag } = queueTransport([taggedAnswer([{ name: 'Meet A' }], '"v1"'), taggedAnswer([meetRow('Meet A')], '"v2"')]);

    const failures = await Promise.all([fetchApiMeets(), fetchApiMeets()].map((read) => read.then(() => null, (error: unknown) => error)));
    expect(failures.map(String)).toEqual(['Error: /meets[0] missing fields: status', 'Error: /meets[0] missing fields: status']);
    expect(dataCalls()).toHaveLength(1);
    await expect(fetchApiMeets()).resolves.toHaveLength(1);
    expect(sentTag(1)).toBeUndefined();
  });

  it('retries without a tag when a bodiless answer names a different tag than was sent', async () => {
    const { sentTag, dataCalls } = queueTransport([
      taggedAnswer([meetRow('Meet A')], '"v1"'),
      { etag: '"other"' },
      taggedAnswer([meetRow('Meet B')], '"v2"'),
    ]);

    await fetchApiMeets();
    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet B' }]);
    expect(dataCalls()).toHaveLength(3);
    expect(sentTag(1)).toBe('"v1"');
    expect(sentTag(2)).toBeUndefined();
  });

  it('treats a bodiless answer to a call that carried no tag as an error after one retry', async () => {
    const { sentTag, dataCalls } = queueTransport([{ etag: '"v1"' }, { etag: '"v1"' }]);

    await expect(fetchApiMeets()).rejects.toThrow('/meets answered without a body');
    expect(dataCalls()).toHaveLength(2);
    expect(sentTag(0)).toBeUndefined();
    expect(sentTag(1)).toBeUndefined();

    queueTransport([{ etag: '"v1"' }, taggedAnswer([meetRow('Meet A')], '"v1"')]);
    await expect(fetchApiMeets()).resolves.toMatchObject([{ name: 'Meet A' }]);
  });

  it('forgets the tag when a full answer carries no usable etag', async () => {
    const { sentTag } = queueTransport([
      taggedAnswer([meetRow('Meet A')], '"v1"'),
      taggedAnswer([meetRow('Meet B')], ''),
      taggedAnswer([meetRow('Meet B')], '  '),
      taggedAnswer([meetRow('Meet B')], ''),
    ]);
    await fetchApiMeets();
    await fetchApiMeets();
    await fetchApiMeets();
    await fetchApiMeets();
    expect(sentTag(1)).toBe('"v1"');
    expect(sentTag(2)).toBeUndefined();
    expect(sentTag(3)).toBeUndefined();
  });

  it('asks about the current hour but keeps the meets list tag across hours', async () => {
    const { sentTag, dataCalls } = queueTransport([
      taggedAnswer([meetRow('Meet A')], '"v1"'),
      { etag: '"v1"' },
      { etag: '"v1"' },
    ]);

    await fetchApiMeets();
    jest.setSystemTime(new Date('2026-06-20T12:59:59.000Z'));
    await fetchApiMeets();
    jest.setSystemTime(new Date('2026-06-20T13:00:00.000Z'));
    await fetchApiMeets();

    expect(dataCalls().map((call) => call.args.now)).toEqual([
      Date.parse('2026-06-20T12:00:00.000Z'),
      Date.parse('2026-06-20T12:00:00.000Z'),
      Date.parse('2026-06-20T13:00:00.000Z'),
    ]);
    expect(sentTag(1)).toBe('"v1"');
    expect(sentTag(2)).toBe('"v1"');
  });
});
