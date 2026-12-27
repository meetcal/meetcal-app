import { mockIsNetworkAvailable } from '@/test-support/mocked-network';
import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { flushPromises } from '@/test-support/async';
import { itemAt } from '@/test-support/checked-access';
import { taggedAnswer } from '@/test-support/json-transport-stub';
import { apiFailure, installTransport } from '@/test-support/recording-transport';
import { revalidateTagged } from '@/test-support/promised';

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));

type Reply = ReturnType<typeof taggedAnswer> | { etag: string };

function heldTransport() {
  const replies: { answer: (reply: Reply) => void; fail: (error: Error) => void }[] = [];
  const { dataCalls } = installTransport(
    () =>
      new Promise<Reply>((resolve, reject) => {
        replies.push({ answer: resolve, fail: reject });
      }),
  );
  return {
    answer: (index: number, reply: Reply) => itemAt(replies, index).answer(reply),
    fail: (index: number, status: number) => itemAt(replies, index).fail(apiFailure(status)),
    sentTags: () => dataCalls().map((call) => call.args.ifNoneMatch),
  };
}

const read = (knownTag: string | null = null, validate: (json: unknown) => unknown = (json) => json) =>
  revalidateTagged('/meets', 'meets:list', {}, validate, { knownTag });

async function remember(transport: ReturnType<typeof heldTransport>, body: string, tag: string) {
  const first = read();
  await flushPromises();
  transport.answer(0, taggedAnswer(body, tag));
  await first;
}

async function tagSentNext(transport: ReturnType<typeof heldTransport>) {
  const next = read();
  await flushPromises();
  const index = transport.sentTags().length - 1;
  transport.answer(index, taggedAnswer('next', 'next'));
  await next;
  return transport.sentTags()[index];
}

beforeEach(() => {
  resetServerClockForTests();
  clearHttpValidatorCache();
  jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  setApiTransportForTests(null);
  resetServerClockForTests();
  clearHttpValidatorCache();
  jest.restoreAllMocks();
});

describe('reads that share an answer', () => {
  it('gives each caller the answer as its own validator reads it', async () => {
    const transport = heldTransport();
    const first = read(null, (json) => `first ${String(json)}`);
    const second = read(null, (json) => `second ${String(json)}`);
    await flushPromises();
    transport.answer(0, taggedAnswer('meets', 'v1'));

    await expect(first).resolves.toEqual({ status: 'fresh', value: 'first meets', tag: 'v1' });
    await expect(second).resolves.toEqual({ status: 'fresh', value: 'second meets', tag: 'v1' });
    expect(transport.sentTags()).toEqual([undefined]);
  });

  it('asks separately for callers that hold different tags', async () => {
    const transport = heldTransport();
    const stored = read('stored');
    const untagged = read();
    await flushPromises();
    transport.answer(0, { etag: 'stored' });
    transport.answer(1, taggedAnswer('meets', 'stored'));

    await expect(stored).resolves.toEqual({ status: 'unchanged', tag: 'stored' });
    await expect(untagged).resolves.toEqual({ status: 'fresh', value: 'meets', tag: 'stored' });
    expect(transport.sentTags()).toEqual(['stored', undefined]);
  });

  it('keeps sharing the replacement read when the one started before a cache clear finishes', async () => {
    const transport = heldTransport();
    const before = read();
    await flushPromises();
    clearHttpValidatorCache();
    const after = read();
    await flushPromises();
    transport.answer(0, taggedAnswer('before', 'v1'));
    await expect(before).resolves.toMatchObject({ value: 'before' });
    const joining = read();
    await flushPromises();
    expect(transport.sentTags()).toEqual([undefined, undefined]);
    transport.answer(1, taggedAnswer('after', 'v2'));
    await expect(after).resolves.toMatchObject({ value: 'after' });
    await expect(joining).resolves.toMatchObject({ value: 'after' });
  });

  it('leaves no unhandled rejection behind when a read breaks', async () => {
    heldTransport();
    const broken = new Error('network state broke');
    mockIsNetworkAvailable.mockRejectedValueOnce(broken);

    await expect(revalidateTagged('/results', 'results:byMeet', {}, (json) => json)).rejects.toThrow('network state broke');
    await new Promise((resolve) => setImmediate(resolve));
  });
});

describe('reads that answer out of order', () => {
  it('keeps the answer to the later read when the earlier one lands last', async () => {
    const transport = heldTransport();
    const earlier = read('stored');
    const later = read();
    await flushPromises();
    transport.answer(1, taggedAnswer('new', 'v2'));
    await later;
    transport.answer(0, taggedAnswer('old', 'v1'));

    await expect(earlier).resolves.toEqual({ status: 'fresh', value: 'new', tag: 'v2' });
    await expect(tagSentNext(transport)).resolves.toBe('v2');
  });

  it('answers an unchanged read with the newer answer that landed meanwhile', async () => {
    const transport = heldTransport();
    await remember(transport, 'old', 'v1');
    const unchanged = read();
    const changed = read('stored');
    await flushPromises();
    transport.answer(2, taggedAnswer('new', 'v2'));
    await changed;
    transport.answer(1, { etag: 'v1' });

    await expect(unchanged).resolves.toEqual({ status: 'fresh', value: 'new', tag: 'v2' });
  });

  it('counts an unchanged answer as newer than a read that started before it', async () => {
    const transport = heldTransport();
    await remember(transport, 'current', 'v2');
    const earlier = read('stored');
    const unchanged = read();
    await flushPromises();
    transport.answer(2, { etag: 'v2' });
    await unchanged;
    transport.answer(1, taggedAnswer('old', 'v1'));

    await expect(earlier).resolves.toEqual({ status: 'fresh', value: 'current', tag: 'v2' });
  });
});

describe('forgetting a remembered answer', () => {
  it('does not put back an answer dropped while its read was in flight', async () => {
    const transport = heldTransport();
    await remember(transport, 'meets', 'v1');
    const pending = read();
    await flushPromises();
    clearHttpValidatorCache();
    transport.answer(1, { etag: 'v1' });
    await expect(pending).resolves.toMatchObject({ value: 'meets' });

    await expect(tagSentNext(transport)).resolves.toBeUndefined();
  });

  it('drops the answer when the server names another tag, even if asking again fails', async () => {
    const transport = heldTransport();
    await remember(transport, 'meets', 'v1');
    const pending = read().catch((error: unknown) => error);
    await flushPromises();
    transport.answer(1, { etag: 'other' });
    await flushPromises();
    transport.fail(2, 400);
    await expect(pending).resolves.toMatchObject({ status: 400 });

    await expect(tagSentNext(transport)).resolves.toBeUndefined();
  });
});
