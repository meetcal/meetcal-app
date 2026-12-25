import { getFunctionName } from 'convex/server';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { entriesTitle, knownEntries, LISTING_BUDGET_MS, run } from '../../convex/scrapers/entries';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { HARD_STOP_MS, NOT_REACHED, OUT_OF_TIME, RUN_BUDGET_MS } from '../../convex/scrapers/lib/budget';
import { fetchJson } from '../../convex/scrapers/lib/http';
import { handlerOf } from '../support/fakeDb';

jest.mock('../../convex/scrapers/lib/http', () => ({ ...jest.requireActual('../../convex/scrapers/lib/http'), fetchJson: jest.fn() }));

const targets = ['A', 'B', 'C'].map((label, i) => ({ label: `Meet ${label}`, url: `https://usaweightlifting.sport80.com/public/events/${100 + i}/entries/${200 + i}` }));
const entrant = { id: 1, member_id: '1000001', first_name: 'Ann', last_name: 'Lee', weightlifting_age: 30, club: 'Club', gender: 'Female', weight_class: '63', entry_total: 150 };
const meetOf = (url: string) => targets.find((target) => url.includes(`/datatable/${/events\/(\d+)/.exec(target.url)![1]}/`))!.label;

function deployment(afterStoring: (meet: string) => void = () => {}, memberWsos: () => Promise<Record<string, string>> = async () => ({})) {
  const stored: string[] = [];
  const listed: [string, number][] = [];
  const ctx = {
    runQuery: async (ref: unknown, args: { title?: string }) => {
      const name = getFunctionName(ref as never);
      if (name === 'scrapers/entryTargets:list') return targets;
      if (name === 'scrapers/queries:entriesMeet') return { name: args.title, status: 'upcoming', startDate: '2099-01-01', endDate: '2099-01-01', bySource: true };
      return await memberWsos();
    },
    runMutation: async (ref: unknown, args: { meet: string; rows?: unknown[] }) => {
      if (getFunctionName(ref as never) === 'ingest:recordSport80Entrants') {
        listed.push([args.meet, args.rows?.length ?? 0]);
        return { published: false, inserted: 0, updated: 0, deleted: 0 };
      }
      stored.push(args.meet);
      afterStoring(args.meet);
      return { inserted: 1, updated: 0, unchanged: 0, sessionSkipped: 0, notOnStartList: 0, rejected: 0, deleted: 0 };
    },
  };
  const failedSources = () =>
    handlerOf<Record<string, never>>(run)(ctx, {}).then(
      () => [] as string[],
      (error: unknown) => describeFailure(error).failedSources ?? [],
    );
  const failureText = () => handlerOf<Record<string, never>>(run)(ctx, {}).then(() => '', (error: unknown) => describeFailure(error).error);
  const unreached = () =>
    handlerOf<Record<string, never>>(run)(ctx, {}).then(
      () => [] as string[],
      (error: unknown) => (describeFailure(error).failures ?? []).filter((f) => f.notReached).map((f) => f.source),
    );
  const dryRun = () => handlerOf<{ dryRun: boolean }, { label: string; meet?: string; error?: string }[]>(run)(ctx, { dryRun: true });
  return { stored, listed, failedSources, failureText, unreached, dryRun };
}

function holdLists() {
  let arrive: (page: unknown) => void = () => {};
  jest.mocked(fetchJson).mockImplementation(async (url: string) => (url.includes('?') ? new Promise((resolve) => (arrive = resolve)) : { title: `${meetOf(url)} - Members` }));
  return (page: unknown) => arrive(page);
}

beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 10, 11, 7, 25) });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(fetchJson).mockImplementation(async (url: string) => (url.includes('?') ? { total: 1, data: [entrant] } : { title: `${meetOf(url)} - Members` }));
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('a dry run of the entries', () => {
  it('names the stored meet of a target whose entries could not be read', async () => {
    jest.mocked(fetchJson).mockImplementation(async (url: string) => (url.includes('?') ? { total: 2, data: [entrant] } : { title: `${meetOf(url)} - Members` }));
    const results = await deployment().dryRun();
    expect(results[0]).toMatchObject({ label: 'Meet A', meet: 'Meet A', error: expect.any(String) });
  });
});

describe("the entries run's time budget (#574)", () => {
  it('stores every target when the run stays inside its budget', async () => {
    const { stored, failedSources } = deployment();
    expect(await failedSources()).toEqual([]);
    expect(stored).toEqual(['Meet A', 'Meet B', 'Meet C']);
  });

  it("records each target's whole Sport80 list after storing its entries", async () => {
    const { listed, failedSources } = deployment();
    expect(await failedSources()).toEqual([]);
    expect(listed).toEqual([
      ['Meet A', 1],
      ['Meet B', 1],
      ['Meet C', 1],
    ]);
  });

  it('stores the targets it reached and fails naming the ones it did not, the same ones every run', async () => {
    const slowFirstTarget = (meet: string) => {
      if (meet === 'Meet A') jest.advanceTimersByTime(RUN_BUDGET_MS);
    };
    const first = deployment(slowFirstTarget);
    expect(await first.failedSources()).toEqual(['Meet B', 'Meet C']);
    expect(first.stored).toEqual(['Meet A']);
    const second = deployment(slowFirstTarget);
    expect(await second.failedSources()).toEqual(['Meet B', 'Meet C']);
    expect(await deployment(slowFirstTarget).failureText()).toContain(`Meet B: ${NOT_REACHED}`);
    expect(await deployment(slowFirstTarget).unreached()).toEqual(['Meet B', 'Meet C']);
  });

  it('finishes storing a target whose write runs past the hard stop, since only reads are cancelled', async () => {
    const { stored, listed, failedSources } = deployment((meet) => {
      if (meet === 'Meet A') jest.advanceTimersByTime(HARD_STOP_MS);
    });
    expect(await failedSources()).toEqual(['Meet B', 'Meet C']);
    expect(stored).toEqual(['Meet A']);
    expect(listed).toEqual([['Meet A', 1]]);
  });

  it('stores nothing for a target whose list arrives after the run gave up on it', async () => {
    const listArrives = holdLists();
    const { stored, failureText } = deployment();
    const failure = failureText();
    await jest.advanceTimersByTimeAsync(HARD_STOP_MS);
    expect(await failure).toContain(`Meet A: ${OUT_OF_TIME}`);
    listArrives({ total: 1, data: [entrant] });
    await jest.advanceTimersByTimeAsync(0);
    expect(stored).toEqual([]);
  });

  it('asks Sport80 for no more pages of a list it gave up on', async () => {
    const listArrives = holdLists();
    const failure = deployment().failureText();
    await jest.advanceTimersByTimeAsync(HARD_STOP_MS);
    expect(await failure).toContain(`Meet A: ${OUT_OF_TIME}`);
    const asked = jest.mocked(fetchJson).mock.calls.length;
    listArrives({ total: 2, data: [entrant] });
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.mocked(fetchJson).mock.calls).toHaveLength(asked);
  });

  it('stops waiting for a target still reading at the hard stop, so the run ends and names it', async () => {
    jest.mocked(fetchJson).mockImplementation(() => new Promise(() => {}));
    const { stored, failureText } = deployment();
    const failure = failureText();
    await jest.advanceTimersByTimeAsync(HARD_STOP_MS);
    const text = await failure;
    expect(text).toContain(`Meet A: ${OUT_OF_TIME}`);
    expect(text).toContain(`Meet B: ${NOT_REACHED}`);
    expect(text).toContain(`Meet C: ${NOT_REACHED}`);
    expect(stored).toEqual([]);
    expect(jest.mocked(fetchJson).mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  });
});

describe("a list whose title only a finished meet has (#914)", () => {
  const NOW = Date.UTC(2026, 10, 11, 7, 25);
  const [{ label, url }] = targets as [{ label: string; url: string }];
  const listedAs = (subtitle: string, name = label) => ({ total: 1, data: [{ id: 100, name, address: 'Gym, 1 Main St, Reno, NV, 89501', subtitle }] });
  const UNLISTED = { total: 1, data: [{ id: 999, name: 'Another Meet', address: 'Gym, 1 Main St, Reno, NV, 89501', subtitle: '06/05/2027 - 06/06/2027' }] };

  function nightly(listing: () => Promise<unknown>, { bySource = false, only = [label], endDate = '2026-06-07' } = {}) {
    const isListing = (address: string) => address.includes('/widget/');
    jest.mocked(fetchJson).mockReset();
    jest.mocked(fetchJson).mockImplementation(async (address: string) => {
      if (isListing(address)) return await listing();
      return address.includes('?') ? { total: 1, data: [entrant] } : { title: `${meetOf(address)} - Members` };
    });
    const written: string[] = [];
    const ctx = {
      runQuery: async (ref: unknown, args: { title?: string }) => {
        const name = getFunctionName(ref as never);
        if (name === 'scrapers/entryTargets:list') return targets;
        return name === 'scrapers/queries:entriesMeet' ? { name: args.title, status: 'completed', startDate: endDate, endDate, bySource } : {};
      },
      runMutation: async (ref: unknown) => written.push(getFunctionName(ref as never)),
    };
    const failure = () => handlerOf<{ only: string[] }>(run)(ctx, { only }).then(() => null, (error: unknown) => describeFailure(error));
    const listingReads = () => jest.mocked(fetchJson).mock.calls.filter(([address]) => isListing(address)).length;
    return { written, failure, listingReads };
  }

  beforeEach(() => jest.setSystemTime(NOW));

  it.each([
    ["next year's dates", '06/05/2027 - 06/06/2027'],
    ['dates a few months after the finished meet', '11/28/2026 - 11/29/2026'],
    ['no dates yet', 'TBD'],
  ])('is kept, and reported, while Sport80 lists its event with %s', async (_with, dates) => {
    const { written, failure } = nightly(async () => listedAs(dates));
    expect((await failure())?.error).toContain(`(Sport80 event 100) is no stored meet`);
    expect(written).toEqual([]);
  });

  it.each([
    ['no longer lists its event', UNLISTED],
    ['still lists it with the dates it had', listedAs('06/06/2026 - 06/07/2026')],
    ['still lists it as an adaptive meet with the dates it had', listedAs('06/06/2026 - 06/07/2026', `Adaptive ${label}`)],
  ])('is dropped when Sport80 %s', async (_what, listing) => {
    const { written, failure } = nightly(async () => listing);
    expect(await failure()).toBeNull();
    expect(written).toEqual(['scrapers/entryTargets:remove', 'ingest:forgetSport80Entrants']);
  });

  it('is kept when the listing cannot be read', async () => {
    const { written, failure } = nightly(async () => Promise.reject(new Error('listing down')));
    expect(await failure()).toMatchObject({ failedSources: [label] });
    expect(written).toEqual([]);
  });

  it('is kept when the listing has no events at all', async () => {
    const { written, failure } = nightly(async () => ({ total: 0, data: [] }));
    expect((await failure())?.error).toContain("Sport80's upcoming listing has no events");
    expect(written).toEqual([]);
  });

  it('is kept when the listing takes too long, and the targets after it are still read', async () => {
    const { written, failure, listingReads } = nightly(() => new Promise(() => {}), { only: targets.map((target) => target.label) });
    const failed = failure();
    await jest.advanceTimersByTimeAsync(LISTING_BUDGET_MS);
    expect((await failed)?.error).toContain('took more than 60 seconds');
    expect((await failed)?.error).not.toContain(NOT_REACHED);
    expect(listingReads()).toBe(1);
    expect(written).toEqual([]);
  });

  it('reads the listing once a run, and not at all for a meet stored under the event id', async () => {
    const all = targets.map((target) => target.label);
    const byTitle = nightly(async () => UNLISTED, { only: all });
    await byTitle.failure();
    expect(byTitle.listingReads()).toBe(1);
    const byId = nightly(async () => UNLISTED, { only: [url], bySource: true });
    expect(await byId.failure()).toBeNull();
    expect(byId.listingReads()).toBe(0);
    expect(byId.written).toContain('scrapers/entryTargets:remove');
  });
});

it("names a target whose members' WSOs could not be looked up, and stores the others", async () => {
  const memberWsos = jest.fn(async () => ({})).mockRejectedValueOnce(new Error('lookup failed'));
  const { stored, failedSources } = deployment(undefined, memberWsos);
  expect(await failedSources()).toEqual(['Meet A']);
  expect(stored).toEqual(['Meet B', 'Meet C']);
  expect(console.error).toHaveBeenCalledWith('entries (Meet A): lookup failed');
});

describe('the reads the schedule builder waits for', () => {
  const url = 'https://usaweightlifting.sport80.com/public/events/100/entries/200';
  const failed = new TypeError('fetch failed');
  const contextWith = (runQuery: () => Promise<unknown>) => ({ runQuery }) as unknown as Parameters<typeof knownEntries>[0];

  it('ask once when told to, while the nightly run retries', async () => {
    const retries = () => jest.mocked(fetchJson).mock.calls.map(([, options]) => options?.retry);
    jest.mocked(fetchJson).mockClear();
    await runScraper(entriesTitle(url, 'none'));
    await runScraper(knownEntries(contextWith(async () => ({})), url, 'Meet A', 'none'));
    expect(retries()).toEqual(['none', 'none']);
    jest.mocked(fetchJson).mockClear();
    await deployment().failedSources();
    expect(new Set(retries())).toEqual(new Set([undefined]));
  });

  it('reject with the original error when Sport80 or the database fails', async () => {
    const query = jest.fn().mockRejectedValue(failed);
    await expect(runScraper(knownEntries(contextWith(query), url, 'Meet A', 'none'))).rejects.toBe(failed);
    expect(query).toHaveBeenCalledTimes(1);
    jest.mocked(fetchJson).mockRejectedValue(failed);
    await expect(runScraper(knownEntries(contextWith(query), url, 'Meet A', 'none'))).rejects.toBe(failed);
    await expect(runScraper(entriesTitle(url, 'none'))).rejects.toBe(failed);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
