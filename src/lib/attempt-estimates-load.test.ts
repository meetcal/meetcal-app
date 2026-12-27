import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as AtomRegistry from 'effect/reactivity/AtomRegistry';

import type { AthleteMeetResult, LiftResult } from '@/data/types/athletes';
import { attemptEstimatesOf, type AttemptEstimatesView } from '@/lib/attempt-estimates-load';
import { SubscriptionUnchecked } from '@/lib/subscription-unchecked';
import { ATTEMPT_HISTORY_YEARS, getHistoryCutoffDate } from '@/utils/dateTime';
import { deferred } from '@/test-support/async';

type Steps = {
  network: () => Promise<boolean>;
  storedRoster: () => Promise<LiftResult[]>;
  storedResults: (names: string[]) => Promise<Record<string, AthleteMeetResult[]>>;
  roster: () => Promise<LiftResult[]>;
  history: (names: string[], cutoffDate: string) => Promise<AthleteMeetResult[]>;
  save: (athletes: LiftResult[]) => Promise<void>;
};

let mockSteps: { [Step in keyof Steps]: jest.Mock<ReturnType<Steps[Step]>, Parameters<Steps[Step]>> };
let mockBugIn: keyof Steps | null = null;
const mockBug = new TypeError('not a function');
const mockStep = <A>(step: keyof Steps, work: () => Promise<A>) =>
  jest.requireActual<typeof import('effect/Effect')>('effect/Effect').suspend(() =>
    mockBugIn === step
      ? jest.requireActual<typeof import('effect/Effect')>('effect/Effect').die(mockBug)
      : jest.requireActual<typeof import('@/lib/effects')>('@/lib/effects').attempting(work),
  );

jest.mock('@/lib/networkUtils', () => ({ networkAvailable: jest.requireActual<typeof import('effect/Effect')>('effect/Effect').promise(() => mockSteps.network()) }));
jest.mock('@/lib/api/results-api', () => ({
  recentResults: (names: string[], cutoffDate: string) => mockStep('history', () => mockSteps.history(names, cutoffDate)),
}));
jest.mock('@/lib/database/queries', () => ({ latestSessionRoster: () => mockStep('roster', () => mockSteps.roster()) }));
jest.mock('@/lib/database/athlete-history-store', () => ({
  cachedResults: (names: string[]) => mockStep('storedResults', () => mockSteps.storedResults(names)),
}));
jest.mock('@/lib/database/session-roster-cache', () => ({
  storedSessionRoster: () => mockStep('storedRoster', () => mockSteps.storedRoster()),
  sessionRosterSaved: (_meet: string, _session: number, _platform: string, athletes: LiftResult[]) =>
    mockStep('save', () => mockSteps.save(athletes)),
}));

const lifter = (name: string, number = 1): LiftResult => ({
  memberId: name,
  name,
  age: 25,
  club: 'Club',
  gender: 'Men',
  weightClass: '89kg',
  entryTotal: 250,
  adaptive: false,
  session: { number, platform: 'Red' },
});

const result = (name: string, best: number, date = '2099-01-01') =>
  ({ name, meet: 'Meet', date, snatch_best: best, cj_best: best, total: best * 2 }) as unknown as AthleteMeetResult;

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

function openEstimates(steps: Partial<Steps> = {}) {
  mockSteps = {
    network: jest.fn(steps.network ?? (async () => true)),
    storedRoster: jest.fn(steps.storedRoster ?? (async () => [])),
    storedResults: jest.fn(steps.storedResults ?? (async () => ({}))),
    roster: jest.fn(steps.roster ?? (async () => [lifter('Fresh Lifter')])),
    history: jest.fn(steps.history ?? (async () => [])),
    save: jest.fn(steps.save ?? (async () => {})),
  };
  const registry = AtomRegistry.make();
  const { view, loaded } = attemptEstimatesOf({ meet: 'Test Meet', sessionNumber: 1, platform: 'Red' });
  registry.mount(view);
  const seen: AttemptEstimatesView[] = [registry.get(view)];
  registry.subscribe(view, (shown) => seen.push(shown));
  const started = () => Effect.runFork(loaded.pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry)));
  let running = started();
  return {
    seen,
    shown: () => registry.get(view),
    names: () => registry.get(view).estimates.map(({ athleteName }) => athleteName),
    leave: () => running.interruptUnsafe(),
    again: () => {
      running = started();
    },
    settled: async () => {
      const exit = await Effect.runPromise(Fiber.await(running));
      await nextTask();
      return exit;
    },
  };
}

const settledWith = async (steps: Partial<Steps>) => {
  const screen = openEstimates(steps);
  await screen.settled();
  return screen;
};

const fail = async (): Promise<never> => {
  throw new Error('down');
};

describe('loading attempt estimates', () => {
  let errors: jest.SpyInstance;
  let warnings: jest.SpyInstance;

  beforeEach(() => {
    mockBugIn = null;
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    warnings = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('shows the stored session while it refreshes, then the new one', async () => {
    const screen = await settledWith({ storedRoster: async () => [lifter('Stored Lifter')] });
    expect(screen.seen.map(({ estimates, loading, refreshing }) => [estimates.map(({ athleteName }) => athleteName), loading, refreshing])).toEqual([
      [[], true, false],
      [['Stored Lifter'], false, true],
      [['Fresh Lifter'], false, true],
      [['Fresh Lifter'], false, false],
    ]);
    expect(screen.shown().loadIssue).toBeNull();
  });

  it('stays loading until the server answers when nothing is stored', async () => {
    const roster = deferred<LiftResult[]>();
    const screen = openEstimates({ roster: () => roster.promise });
    await nextTask();
    expect(mockSteps.roster).toHaveBeenCalledTimes(1);
    expect(screen.shown()).toMatchObject({ loading: true, refreshing: false });
    expect(mockSteps.history).not.toHaveBeenCalled();
    roster.resolve([lifter('A Lifter'), lifter('A Lifter'), lifter(' ')]);
    await screen.settled();
    expect(mockSteps.history.mock.calls.map(([names]) => names)).toEqual([['A Lifter']]);
  });

  it('does not wait for the session to be stored', async () => {
    const screen = await settledWith({ save: () => new Promise(() => {}) });
    expect(screen.names()).toEqual(['Fresh Lifter']);
    expect(screen.shown().loading).toBe(false);
  });

  it('counts only the stored results inside the history window', async () => {
    const cutoffDate = getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS);
    const stored = lifter('Stored Lifter');
    const estimateFrom = async (results: AthleteMeetResult[]) => {
      const { shown } = await settledWith({
        network: async () => false,
        storedRoster: async () => [stored],
        storedResults: async () => ({ 'Stored Lifter': results }),
      });
      return shown().estimates;
    };
    const recent = await estimateFrom([result('Stored Lifter', 120, cutoffDate)]);
    expect(await estimateFrom([result('Stored Lifter', 120, cutoffDate), result('Stored Lifter', 200, '1999-01-01')])).toEqual(recent);
    expect(await estimateFrom([])).not.toEqual(recent);
  });

  it('asks nothing while offline, and says so over the stored session', async () => {
    const screen = await settledWith({ network: async () => false, storedRoster: async () => [lifter('Stored Lifter')] });
    expect(screen.shown()).toMatchObject({ loading: false, refreshing: false, loadIssue: 'offline' });
    expect(screen.names()).toEqual(['Stored Lifter']);
    expect(screen.seen.some(({ refreshing }) => refreshing)).toBe(false);
    expect(mockSteps.roster).not.toHaveBeenCalled();
    expect(mockSteps.history).not.toHaveBeenCalled();
  });

  it('looks for stored results only for athletes with a name', async () => {
    await settledWith({ storedRoster: async () => [lifter('Stored Lifter'), lifter(' ')] });
    expect(mockSteps.storedResults.mock.calls).toEqual([[['Stored Lifter']]]);
  });

  it('asks for the history of the stored athletes before the server names the session', async () => {
    const roster = deferred<LiftResult[]>();
    const screen = openEstimates({ storedRoster: async () => [lifter('A Lifter')], roster: () => roster.promise });
    await nextTask();
    expect(mockSteps.history.mock.calls).toEqual([[['A Lifter'], getHistoryCutoffDate(ATTEMPT_HISTORY_YEARS)]]);
    roster.resolve([lifter('A Lifter'), lifter('A Lifter'), lifter(' '), lifter('B Lifter')]);
    await screen.settled();
    expect(mockSteps.history.mock.calls.map(([names]) => names)).toEqual([['A Lifter'], ['B Lifter']]);
  });

  it('keeps only the athletes of its session, and stores them', async () => {
    const screen = await settledWith({ roster: async () => [lifter('Mine'), lifter('Other Session', 2)] });
    expect(screen.names()).toEqual(['Mine']);
    expect(mockSteps.save).toHaveBeenCalledWith([lifter('Mine')]);
  });

  it('keeps the stored session when the server answers without athletes', async () => {
    const screen = await settledWith({ storedRoster: async () => [lifter('Stored Lifter')], roster: async () => [] });
    expect(screen.names()).toEqual(['Stored Lifter']);
    expect(screen.shown()).toMatchObject({ loading: false, refreshing: false, loadIssue: null });
    expect(mockSteps.save).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Steps>]>([
    ['the session', { roster: fail }],
    ['the history', { history: fail }],
  ])('says the load failed, and logs why, when the request for %s fails', async (_request, steps) => {
    const screen = await settledWith({ storedRoster: async () => [lifter('Stored Lifter')], ...steps });
    expect(screen.names()).toEqual(['Stored Lifter']);
    expect(screen.shown()).toMatchObject({ loading: false, refreshing: false, loadIssue: 'failed' });
    expect(errors).toHaveBeenCalledWith('Error loading data:', new Error('down'));
  });

  it('says the subscription could not be checked when that is why a request failed', async () => {
    const { shown } = await settledWith({ history: () => Promise.reject(new SubscriptionUnchecked()) });
    expect(shown().loadIssue).toBe('unchecked');
  });

  it.each<[keyof Steps, string, AttemptEstimatesView['loadIssue'], string[]]>([
    ['storedRoster', 'Reading the stored session athletes hit a bug', null, ['Fresh Lifter']],
    ['storedResults', 'Reading the stored history for the estimates hit a bug', null, ['Fresh Lifter']],
    ['roster', 'Error loading data:', 'failed', ['Stored Lifter']],
    ['history', 'Error loading data:', 'failed', ['Stored Lifter']],
  ])('ends the load and reports it when %s hits a bug', async (step, message, loadIssue, names) => {
    mockBugIn = step;
    const screen = await settledWith({ storedRoster: async () => [lifter('Stored Lifter')] });
    expect(screen.shown()).toMatchObject({ loading: false, refreshing: false, loadIssue });
    expect(screen.names()).toEqual(names);
    expect(errors).toHaveBeenCalledWith(message, mockBug);
  });

  it.each(['fails', 'hits a bug'])('shows the estimates, and warns, when storing the session %s', async (how) => {
    if (how === 'hits a bug') mockBugIn = 'save';
    const screen = await settledWith({ save: fail });
    expect(screen.names()).toEqual(['Fresh Lifter']);
    expect(screen.shown().loadIssue).toBeNull();
    expect(warnings).toHaveBeenCalledWith('Failed to cache estimator session athletes:', how === 'fails' ? new Error('down') : mockBug);
  });

  it('stores the session even when the screen closes before the history answers', async () => {
    const screen = openEstimates({ history: () => new Promise(() => {}) });
    await nextTask();
    await nextTask();
    screen.leave();
    await screen.settled();
    expect(mockSteps.save).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing more once the screen has closed', async () => {
    const stored = deferred<LiftResult[]>();
    const screen = openEstimates({ storedRoster: () => stored.promise });
    screen.leave();
    stored.resolve([lifter('Stored Lifter')]);
    await screen.settled();
    expect(mockSteps.history).not.toHaveBeenCalled();
    expect(mockSteps.roster).not.toHaveBeenCalled();
    expect(screen.shown()).toMatchObject({ estimates: [], loading: true });
  });

  it('starts over from the loading state when asked to load again', async () => {
    const screen = await settledWith({ roster: fail });
    expect(screen.shown().loadIssue).toBe('failed');
    mockSteps.roster.mockResolvedValue([lifter('Fresh Lifter')]);
    screen.again();
    expect(screen.shown()).toEqual({ estimates: [], loading: true, refreshing: false, loadIssue: null });
    await screen.settled();
    expect(screen.names()).toEqual(['Fresh Lifter']);
    expect(screen.shown().loadIssue).toBeNull();
  });
});
