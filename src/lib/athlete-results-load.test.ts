import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as AtomRegistry from 'effect/reactivity/AtomRegistry';

import {
  athleteResultsOf,
  canRetryFullHistory,
  partialResultsStatus,
  showsCareerStats,
  type AnsweredPages,
  type ApiDetails,
  type AthleteResultsOutcome,
  type SavedResults,
  type ShownResultsSource,
} from '@/lib/athlete-results-load';
import type { AthleteLookup } from '@/data/types/athletes';
import type { AthleteMeetResult } from '@/types/athlete-results';
import { deferred } from '@/test-support/async';
import { getHistoryCutoffDate, YEAR_BESTS_YEARS } from '@/utils/dateTime';

function row(meet: string): AthleteMeetResult {
  return { meet, name: 'Jane Lifter', date: '2026-06-20', total: 200 } as unknown as AthleteMeetResult;
}

type MockedReads = {
  readOffline: () => Promise<AthleteMeetResult[]>;
  readBrowsed: () => Promise<SavedResults | null>;
  rememberFull: (rows: AthleteMeetResult[], details: ApiDetails) => Promise<void>;
  fetchFull: () => Promise<AthleteLookup>;
};

let mockReads: MockedReads;
let mockBugIn: string | undefined;
let mockBug: unknown;
const mockRead = <A>(name: keyof MockedReads, work: () => Promise<A>) =>
  mockBugIn === name
    ? jest.requireActual<typeof import('effect/Effect')>('effect/Effect').die(mockBug)
    : jest.requireActual<typeof import('@/lib/effects')>('@/lib/effects').attempting(work);

const mockAskedFrom = jest.fn();
jest.mock('@/lib/api/results-api', () => ({
  athleteLookup: (_request: unknown, cutoffDate: string) => {
    mockAskedFrom(cutoffDate);
    return mockRead('fetchFull', () => mockReads.fetchFull());
  },
}));
jest.mock('@/lib/database/athlete-history-store', () => ({ cachedAthleteResults: () => mockRead('readOffline', () => mockReads.readOffline()) }));
jest.mock('@/lib/database/browsed-athlete-results', () => ({
  browsedResults: () => mockRead('readBrowsed', () => mockReads.readBrowsed()),
  browsedResultsSaved: (_request: unknown, rows: AthleteMeetResult[], details: ApiDetails) =>
    mockRead('rememberFull', () => mockReads.rememberFull(rows, details)),
}));

const NO_PRS = { snatch: -1, cj: -1, total: -1 };

function api(...rows: AthleteMeetResult[]): AthleteLookup {
  return { kind: 'results', lifter: null, rows, prs: NO_PRS };
}

function saved(...rows: AthleteMeetResult[]) {
  return { rows, details: null };
}

type Screen = MockedReads & { shown: { rows: AthleteMeetResult[]; source: ShownResultsSource } | null; answered: AnsweredPages };

function makeLoad(overrides: Partial<Screen> = {}) {
  const painted: { source: ShownResultsSource; meets: string[] }[] = [];
  const load: Screen = {
    shown: null,
    answered: new Map(),
    readOffline: jest.fn(async () => []),
    readBrowsed: async () => null,
    rememberFull: async () => {},
    fetchFull: jest.fn(async () => api()),
    ...overrides,
  };
  return { load, painted };
}

const nextTask = () => new Promise((r) => setTimeout(r, 0));

function openScreen({ load, painted }: ReturnType<typeof makeLoad>) {
  mockReads = load;
  const registry = AtomRegistry.make();
  const results = athleteResultsOf({ name: 'Jane Lifter' }, load.answered);
  const current = () => registry.get(results.view);
  registry.mount(results.view);
  if (load.shown) registry.set(results.view, { ...current(), loading: false, athleteResults: load.shown.rows, rowsSource: load.shown.source });
  let rowsPainted = current().athleteResults;
  registry.subscribe(results.view, ({ athleteResults, rowsSource }) => {
    if (athleteResults === rowsPainted) return;
    rowsPainted = athleteResults;
    if (rowsSource) painted.push({ source: rowsSource, meets: athleteResults.map((r) => r.meet) });
  });
  const started = () =>
    Effect.runFork(results.loaded({ keepsForOffline: true }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry)));
  let running = started();
  return {
    again: () => {
      running = started();
    },
    current,
    leave: () => running.interruptUnsafe(),
    settled: async (): Promise<AthleteResultsOutcome | null> => {
      await Effect.runPromise(Fiber.await(running));
      await nextTask();
      return current().loadOutcome;
    },
  };
}

const outcomeOf = (screen: ReturnType<typeof makeLoad>) => openScreen(screen).settled();

describe('loading athlete results', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    mockBugIn = undefined;
    jest.restoreAllMocks();
  });

  it('sends the API request before the on-device read finishes', async () => {
    const offline = deferred<AthleteMeetResult[]>();
    const fetchFull = jest.fn(async () => api(row('API')));
    const { load, painted } = makeLoad({ readOffline: () => offline.promise, fetchFull });

    const done = outcomeOf({ load, painted });
    expect(fetchFull).toHaveBeenCalledTimes(1);
    expect(mockAskedFrom).toHaveBeenLastCalledWith(getHistoryCutoffDate(YEAR_BESTS_YEARS));

    offline.resolve([row('Local')]);
    await done;
  });

  it('paints the on-device rows first even when the API answered first', async () => {
    const offline = deferred<AthleteMeetResult[]>();
    const { load, painted } = makeLoad({
      readOffline: () => offline.promise,
      fetchFull: async () => api(row('API')),
    });
    const done = outcomeOf({ load, painted });
    await Promise.resolve();
    offline.resolve([row('Local')]);
    await done;
    expect(painted).toEqual([
      { source: 'offline', meets: ['Local'] },
      { source: 'api', meets: ['API'] },
    ]);
  });

  it('does not let an empty API answer clobber on-device rows', async () => {
    const { load, painted } = makeLoad({
      readOffline: async () => [row('Local')],
      fetchFull: async () => api(),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('offline-partial');
    expect(painted).toEqual([{ source: 'offline', meets: ['Local'] }]);
  });

  it('replaces the on-device rows with the lifters to choose from when the name is shared', async () => {
    const choice: AthleteLookup = { kind: 'choose', name: 'Jane Lifter', lifters: [], otherResults: 2 };
    const { load, painted } = makeLoad({
      readOffline: async () => [row('Local')],
      fetchFull: async () => choice,
    });
    const screen = openScreen({ load, painted });
    await expect(screen.settled()).resolves.toBe('shown');
    expect(painted).toEqual([{ source: 'offline', meets: ['Local'] }]);
    expect(screen.current()).toMatchObject({ choice, athleteResults: [], rowsSource: null, loading: false });
  });

  it('passes the server’s PR marks and lifter with the API rows', async () => {
    const lifter = { id: '20730', name: 'Jane Lifter', label: 'Age 37' };
    const prs = { snatch: 0, cj: -1, total: 0 };
    const { load, painted } = makeLoad({
      fetchFull: async () => ({ kind: 'results', lifter, rows: [row('API')], prs }),
    });
    const screen = openScreen({ load, painted });
    await screen.settled();
    expect(screen.current().details).toEqual({ lifter, prs });
  });

  it('shows an empty API answer when nothing else was shown', async () => {
    const rememberFull = jest.fn(async () => {});
    const { load, painted } = makeLoad({ rememberFull });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(painted).toEqual([{ source: 'api', meets: [] }]);
    expect(rememberFull).not.toHaveBeenCalled();
  });

  it('keeps the on-device rows when the request fails, says they are partial, and never rejects', async () => {
    const full = deferred<AthleteLookup>();
    const offline = deferred<AthleteMeetResult[]>();
    const { load, painted } = makeLoad({
      readOffline: () => offline.promise,
      fetchFull: () => full.promise,
    });
    const done = outcomeOf({ load, painted });
    full.reject(new Error('offline'));
    await Promise.resolve();
    offline.resolve([row('Local')]);
    await expect(done).resolves.toBe('offline-partial');
    expect(painted).toEqual([{ source: 'offline', meets: ['Local'] }]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('logs a failed request when there was nothing to show', async () => {
    const { load, painted } = makeLoad({
      fetchFull: async () => {
        throw new Error('offline');
      },
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('failed');
    expect(painted).toEqual([]);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it('falls through to the API when the on-device read throws', async () => {
    const { load, painted } = makeLoad({
      readOffline: async () => {
        throw new Error('corrupt');
      },
      fetchFull: async () => api(row('API')),
    });
    await outcomeOf({ load, painted });
    expect(painted).toEqual([{ source: 'api', meets: ['API'] }]);
  });

  it('skips the on-device read when the screen already holds rows', async () => {
    const readOffline = jest.fn(async () => [row('Local')]);
    const { load, painted } = makeLoad({
      shown: { rows: [row('Memo')], source: 'api' },
      readOffline,
      fetchFull: async () => api(),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(readOffline).not.toHaveBeenCalled();
    expect(painted).toEqual([]);
  });

  it('keeps rows the API already answered complete when a later request fails', async () => {
    const { load, painted } = makeLoad({
      shown: { rows: [row('Memo')], source: 'api' },
      fetchFull: async () => {
        throw new Error('offline');
      },
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(painted).toEqual([]);
  });

  it.each([
    ['answers empty', async () => api()],
    [
      'fails',
      async () => {
        throw new Error('offline');
      },
    ],
  ])('keeps on-device rows kept through a retry as partial when the request %s', async (_label, fetchFull) => {
    const { load, painted } = makeLoad({
      shown: { rows: [row('Local')], source: 'offline' },
      readOffline: jest.fn(async () => []),
      fetchFull,
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('offline-partial');
    expect(painted).toEqual([]);
  });

  it('paints nothing once the screen has moved on', async () => {
    const offline = deferred<AthleteMeetResult[]>();
    const { load, painted } = makeLoad({ readOffline: () => offline.promise, fetchFull: async () => api(row('API')) });
    const screen = openScreen({ load, painted });
    screen.leave();
    offline.resolve([row('Local')]);
    await screen.settled();
    expect(painted).toEqual([]);
  });

  it('paints and keeps nothing more when the screen moves on while the request is in flight', async () => {
    const full = deferred<AthleteLookup>();
    const rememberFull = jest.fn(async () => {});
    const { load, painted } = makeLoad({ readOffline: async () => [row('Local')], fetchFull: () => full.promise, rememberFull });
    const screen = openScreen({ load, painted });
    await nextTask();
    expect(painted).toEqual([{ source: 'offline', meets: ['Local'] }]);

    screen.leave();
    full.resolve(api(row('Previous athlete API')));
    await screen.settled();
    expect(painted).toEqual([{ source: 'offline', meets: ['Local'] }]);
    expect(load.answered.size).toBe(0);
    expect(rememberFull).not.toHaveBeenCalled();
  });

  it('does not log a failure for a screen that has moved on', async () => {
    const full = deferred<AthleteLookup>();
    const { load, painted } = makeLoad({ fetchFull: () => full.promise });
    const screen = openScreen({ load, painted });
    screen.leave();
    full.reject(new Error('offline'));
    await expect(screen.settled()).resolves.toBeNull();
    expect(painted).toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('finishes keeping an answer that arrived before the screen was left', async () => {
    const disk = deferred();
    const kept = jest.fn();
    const { load, painted } = makeLoad({ fetchFull: async () => api(row('API')), rememberFull: () => disk.promise.then(kept) });
    const screen = openScreen({ load, painted });
    await screen.settled();
    screen.leave();
    disk.resolve();
    await nextTask();
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it('shows a page it already answered at once, and checks it again', async () => {
    const first = makeLoad({ fetchFull: async () => api(row('API')) });
    await outcomeOf(first);
    const full = deferred<AthleteLookup>();
    const readOffline = jest.fn(async () => [row('Local')]);
    const { load, painted } = makeLoad({ answered: first.load.answered, readOffline, fetchFull: () => full.promise });
    const screen = openScreen({ load, painted });
    expect(screen.current()).toMatchObject({ loading: false, rowsSource: 'api', athleteResults: [row('API')], loadOutcome: null });
    full.resolve(api(row('API'), row('Newer')));
    await expect(screen.settled()).resolves.toBe('shown');
    expect(painted).toEqual([{ source: 'api', meets: ['API', 'Newer'] }]);
    expect(readOffline).not.toHaveBeenCalled();
  });

  it('says the load failed when checking a page that answered empty fails', async () => {
    const first = makeLoad();
    await outcomeOf(first);
    const fetchFull = async () => {
      throw new Error('offline');
    };
    const screen = openScreen(makeLoad({ answered: first.load.answered, fetchFull }));
    await expect(screen.settled()).resolves.toBe('failed');
    expect(screen.current().loadError).toBe('offline');
  });

  it('forgets the last failure as soon as it tries again', async () => {
    const { load, painted } = makeLoad({
      fetchFull: async () => {
        throw new Error('offline');
      },
    });
    const screen = openScreen({ load, painted });
    await screen.settled();
    expect(screen.current()).toMatchObject({ loading: false, loadError: 'offline', loadOutcome: 'failed' });

    const retry = deferred<AthleteLookup>();
    load.fetchFull = () => retry.promise;
    screen.again();
    expect(screen.current()).toMatchObject({ loading: true, loadError: null, loadOutcome: null });
    screen.leave();
  });

  it('shows a choice it already answered without asking again', async () => {
    const choice: AthleteLookup = { kind: 'choose', name: 'Jane Lifter', lifters: [], otherResults: 2 };
    const first = makeLoad({ fetchFull: async () => choice });
    await outcomeOf(first);
    const again = makeLoad({ answered: first.load.answered });
    const screen = openScreen(again);
    await expect(screen.settled()).resolves.toBeNull();
    expect(screen.current()).toMatchObject({ choice, loading: false });
    expect(again.load.fetchFull).not.toHaveBeenCalled();
  });
});

describe('showsCareerStats', () => {
  it('trusts PRs and success rates computed from a whole history, fresh or saved', () => {
    expect(showsCareerStats('api')).toBe(true);
    expect(showsCareerStats('saved')).toBe(true);
    expect(showsCareerStats('offline')).toBe(false);
    expect(showsCareerStats(null)).toBe(false);
  });
});

describe('canRetryFullHistory', () => {
  it('offers a retry whenever the full history did not load', () => {
    expect(canRetryFullHistory('offline-partial')).toBe(true);
    expect(canRetryFullHistory('kept-stale')).toBe(true);
    expect(canRetryFullHistory('failed')).toBe(true);
    expect(canRetryFullHistory('shown')).toBe(false);
    expect(canRetryFullHistory(null)).toBe(false);
  });
});

describe('partialResultsStatus', () => {
  it('says nothing before any rows are shown', () => {
    expect(partialResultsStatus({ source: null, outcome: null, isOffline: true })).toBeNull();
  });

  it('says the full history is still loading behind on-device rows', () => {
    expect(partialResultsStatus({ source: 'offline', outcome: null, isOffline: false })).toMatch(/Loading full history/);
  });

  it('says nothing over a saved history while it refreshes or once it refreshed', () => {
    expect(partialResultsStatus({ source: 'saved', outcome: null, isOffline: false })).toBeNull();
    expect(partialResultsStatus({ source: 'saved', outcome: 'shown', isOffline: false })).toBeNull();
  });

  it('says a saved history may be out of date once its refresh failed', () => {
    expect(partialResultsStatus({ source: 'saved', outcome: 'kept-stale', isOffline: true }))
      .toMatch(/^Offline\. Showing the history saved on this device/);
  });

  it('says the full history is unavailable when online', () => {
    expect(partialResultsStatus({ source: 'offline', outcome: 'offline-partial', isOffline: false }))
      .toMatch(/^Full history unavailable\. Showing downloaded data/);
  });
});

describe('loading athlete results with a browsed copy', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    mockBugIn = undefined;
    jest.restoreAllMocks();
  });

  it('paints the history saved on an earlier visit, and keeps it as possibly stale when the request fails', async () => {
    const readOffline = jest.fn(async () => [row('Downloaded')]);
    const { load, painted } = makeLoad({
      readBrowsed: async () => ({ rows: [row('Kept A'), row('Kept B')], details: { lifter: null, prs: NO_PRS } }),
      readOffline,
      fetchFull: async () => {
        throw new Error('Network request failed');
      },
    });
    const screen = openScreen({ load, painted });
    await expect(screen.settled()).resolves.toBe('kept-stale');
    expect(screen.current().details).toEqual({ lifter: null, prs: NO_PRS });
    expect(painted).toEqual([{ source: 'saved', meets: ['Kept A', 'Kept B'] }]);
    expect(readOffline).not.toHaveBeenCalled();
  });

  it('keeps a saved history on screen through a retry, and replaces it once the request answers', async () => {
    const readBrowsed = jest.fn(async () => saved(row('Kept')));
    const { load, painted } = makeLoad({
      shown: { rows: [row('Kept')], source: 'saved' },
      readBrowsed,
      fetchFull: async () => api(row('Fresh')),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(readBrowsed).not.toHaveBeenCalled();
    expect(painted).toEqual([{ source: 'api', meets: ['Fresh'] }]);
  });

  it('keeps a saved history as possibly stale when the request answers empty over it', async () => {
    const { load, painted } = makeLoad({ readBrowsed: async () => saved(row('Kept')), fetchFull: async () => api() });
    await expect(outcomeOf({ load, painted })).resolves.toBe('kept-stale');
  });

  it('replaces the kept history with the answer and keeps the answer for next time', async () => {
    const rememberFull = jest.fn(async () => {});
    const { load, painted } = makeLoad({
      readBrowsed: async () => saved(row('Kept')),
      rememberFull,
      fetchFull: async () => api(row('Fresh')),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(painted.map((paint) => paint.meets)).toEqual([['Kept'], ['Fresh']]);
    expect(rememberFull).toHaveBeenCalledWith([row('Fresh')], { lifter: null, prs: NO_PRS });
  });

  it('falls back to the downloaded rows when nothing was kept, and never keeps an empty answer', async () => {
    const rememberFull = jest.fn(async () => {});
    const { load, painted } = makeLoad({
      readBrowsed: async () => {
        throw new Error('storage');
      },
      rememberFull,
      readOffline: async () => [row('Downloaded')],
      fetchFull: async () => api(),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('offline-partial');
    expect(painted).toEqual([{ source: 'offline', meets: ['Downloaded'] }]);
    expect(rememberFull).not.toHaveBeenCalled();
  });

  it('never keeps a choice between lifters', async () => {
    const rememberFull = jest.fn(async () => {});
    const { load, painted } = makeLoad({
      readBrowsed: async () => null,
      rememberFull,
      fetchFull: async () => ({ kind: 'choose', name: 'Jane Lifter', lifters: [], otherResults: 1 }),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(rememberFull).not.toHaveBeenCalled();
  });

  it('shows the answer even when keeping it fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { load, painted } = makeLoad({
      readBrowsed: async () => null,
      rememberFull: async () => {
        throw new Error('disk full');
      },
      fetchFull: async () => api(row('Fresh')),
    });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(painted).toEqual([{ source: 'api', meets: ['Fresh'] }]);
  });

  it.each([
    ['the saved copy', 'Reading the saved athlete results hit a bug', { readBrowsed: 'bug' }, 'shown'],
    ['the downloaded copy', 'Reading the downloaded athlete results hit a bug', { readOffline: 'bug' }, 'shown'],
    ['the request', 'Asking for the athlete results hit a bug', { fetchFull: 'bug' }, 'failed'],
  ] as const)('ends the load when %s hits a bug, and reports it', async (_step, message, buggy, outcome) => {
    const bug = new TypeError('not a function');
    const { load, painted } = makeLoad({ fetchFull: async () => api(row('API')) });
    mockBugIn = Object.keys(buggy)[0];
    mockBug = bug;
    const screen = openScreen({ load, painted });
    await expect(screen.settled()).resolves.toBe(outcome);
    expect(screen.current()).toMatchObject({ loading: false, loadError: outcome === 'failed' ? bug.message : null });
    expect(console.error).toHaveBeenCalledWith(message, bug);
  });

  it('reports a bug in the request while saved results stay on screen', async () => {
    mockBugIn = 'fetchFull';
    mockBug = new TypeError('not a function');
    const { load, painted } = makeLoad({ readBrowsed: async () => saved(row('Kept')) });
    await expect(outcomeOf({ load, painted })).resolves.toBe('kept-stale');
    expect(painted.map((paint) => paint.meets)).toEqual([['Kept']]);
    expect(console.error).toHaveBeenCalledWith('Asking for the athlete results hit a bug', mockBug);
  });

  it('shows the answer and reports a bug met while keeping it', async () => {
    const warned = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockBugIn = 'rememberFull';
    mockBug = new TypeError('not a function');
    const { load, painted } = makeLoad({ fetchFull: async () => api(row('Fresh')) });
    await expect(outcomeOf({ load, painted })).resolves.toBe('shown');
    expect(warned).toHaveBeenCalledWith('Could not keep the athlete results for offline', mockBug);
  });
});
