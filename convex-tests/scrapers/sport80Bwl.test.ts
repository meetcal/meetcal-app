import { getFunctionName } from 'convex/server';
import { describeFailure } from '../../convex/lib/cronAlerts';
import { pruneEventResults } from '../../convex/ingest';
import { eventName, formatAthleteResults, formatResults, lifterSighting } from '../../convex/scrapers/parse/sport80';
import { BACKFILL_ATTEMPTS, BACKFILL_RETRY_DELAY_MS } from '../../convex/scrapers/lib/backfill';
import { backfill, backfillEvents, indexYears, MAX_INDEX_YEARS, run } from '../../convex/scrapers/sport80';
import { fakeMutationCtx, handlerOf } from '../support/fakeDb';

const API = 'https://rankings.example.test';
const NOW = Date.UTC(2026, 10, 11, 6, 5);
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async (): Promise<string> => JSON.stringify(body) });
const originalFetch = global.fetch;

const event = (id: number, date: string, routed = true) => ({ event: `British Open ${id}`, start_date: date, action: routed ? [{ route: `/events/${id}` }] : [] });
const lifter = {
  lifter: 'Rhys Jones',
  age_category: "Men's Senior 94Kg",
  body_weight_kg: 92.8,
  snatch_lift_1: 122,
  snatch_lift_2: -127,
  snatch_lift_3: 130,
  best_snatch: 130,
  cj_lift_1: 150,
  cj_lift_2: 155,
  cj_lift_3: 160,
  best_cj: 160,
  total: 290,
};

type Site = { origins: string[]; eventsRead: string[] };

function sport80(index: (year: string) => unknown[], { failingTables = [], unreachable = false }: { failingTables?: string[]; unreachable?: boolean } = {}): Site {
  const site: Site = { origins: [], eventsRead: [] };
  global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    if (url.endsWith('/public/rankings/')) {
      site.origins.push(new URL(url).origin);
      if (unreachable) return { ok: false, status: 503, text: async () => '' };
      return { ok: true, status: 200, text: async (): Promise<string> => `<script>window.env = {"RANKINGS_DOMAIN_URL":"${API}","SERVICES_API_PUBLIC_KEY":"key"};</script>` };
    }
    const path = new URL(url).pathname;
    if (path === '/api/events/table/data') {
      const payload: unknown = JSON.parse(init?.body ?? '{}');
      const year = typeof payload === 'object' && payload !== null && 'date_range_start' in payload ? String(payload.date_range_start).slice(0, 4) : '';
      const data = index(year);
      return json({ data, total: data.length });
    }
    const eventId = /\/api\/events\/(\d+)\/table\/data/.exec(path)?.[1] ?? '';
    site.eventsRead.push(eventId);
    if (failingTables.includes(eventId)) return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
    return json({ data: [lifter], total: 1 });
  }) as never;
  return site;
}

type Stored = { eventId: string; federation: string; meet: string };

function deployment() {
  const stored: Stored[] = [];
  const pruned: { eventId: string; federation?: string }[] = [];
  const failedSourceJobs: string[] = [];
  const scheduled: { name: string; delayMs: number; args: Record<string, unknown> }[] = [];
  const ctx = {
    runQuery: async (_ref: unknown, args: { job: string }): Promise<string[]> => {
      failedSourceJobs.push(args.job);
      return [];
    },
    runMutation: async (ref: unknown, args: { rows?: Stored[]; eventId?: string; federation?: string }) => {
      if (getFunctionName(ref as never) === 'ingest:pruneEventResults') {
        pruned.push({ eventId: args.eventId ?? '', federation: args.federation });
        return { deleted: 0, remaining: 0, unresolved: 0 };
      }
      stored.push(...(args.rows ?? []).map(({ eventId, federation, meet }) => ({ eventId, federation, meet })));
      return { inserted: args.rows?.length ?? 0, updated: 0, unchanged: 0 };
    },
    scheduler: {
      runAfter: async (delayMs: number, ref: unknown, args: Record<string, unknown>) => {
        scheduled.push({ name: getFunctionName(ref as never), delayMs, args });
      },
    },
  };
  return { ctx, stored, pruned, failedSourceJobs, scheduled };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  for (const method of ['error', 'log', 'warn'] as const) jest.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("reading British Weightlifting's Sport80 rows", () => {
  it('names a BWL event by its event field, as USAW events are named by meet', () => {
    expect(eventName({ event: 'British Championships' })).toBe('British Championships');
    expect(eventName({ meet: 'USAW Nationals', event: 'ignored' })).toBe('USAW Nationals');
    expect(eventName({})).toBeNull();
  });

  it('stores BWL results under a bwl- event id and the BWL federation', () => {
    expect(formatResults('BWL', '1049', 'British Open', Date.UTC(2026, 4, 2), [lifter])[0]).toMatchObject({
      eventId: 'bwl-1049',
      federation: 'BWL',
      meet: 'British Open',
      date: '2026-05-02',
      name: 'Rhys Jones',
      age: "Men's Senior 94Kg",
      total: 290,
    });
  });

  it("reads a BWL athlete history's meet from its event field", () => {
    const [row] = formatAthleteResults('BWL', [{ ...lifter, event: 'British Open', date: '2026-05-02' }]);
    expect(row).toMatchObject({ meet: 'British Open', federation: 'BWL', eventId: '', name: 'Rhys Jones' });
  });

  it("prefixes a BWL lifter's athlete id and membership, and reads their region as the WSO", () => {
    const ranking = {
      name: 'Rhys Jones',
      gender: 'M',
      lifter_age: 25,
      club: 'Fixture Lifting Club',
      membership: '5150',
      lift_date: '2026-05-02',
      region: 'England',
      action: [{ type: 'route_button', route: '/public/rankings/member/150/category/1' }],
    };
    expect(lifterSighting('BWL', ranking)).toEqual({
      athleteId: 'bwl-150',
      membership: 'bwl-5150',
      name: 'Rhys Jones',
      gender: 'Men',
      birthYear: 2001,
      club: 'Fixture Lifting Club',
      wso: 'England',
      date: '2026-05-02',
    });
    expect(lifterSighting('BWL', { ...ranking, membership: { type: 'unset' } })?.membership).toBeNull();
  });
});

describe('the nightly BWL results run', () => {
  it("reads bwl.sport80.com, stores and prunes under bwl- ids, and retries the BWL job's own failed sources", async () => {
    const site = sport80((year) => (year === '2026' ? [event(1100, '2026-11-08')] : []));
    const { ctx, stored, pruned, failedSourceJobs } = deployment();
    await handlerOf<{ federation: 'BWL' }>(run)(ctx, { federation: 'BWL' });
    expect(site.origins).toEqual(['https://bwl.sport80.com']);
    expect(site.eventsRead).toEqual(['1100']);
    expect(failedSourceJobs).toEqual(['results-bwl-sport80']);
    expect(stored).toEqual([{ eventId: 'bwl-1100', federation: 'BWL', meet: 'British Open 1100' }]);
    expect(pruned).toEqual([{ eventId: 'bwl-1100', federation: 'BWL' }]);
  });
});

describe('a run asked for events of older years', () => {
  it('reads the event indexes of the years it names, so an older event a prune refused can be stored again', async () => {
    const site = sport80((year) => (year === '2014' ? [event(31, '2014-03-01')] : []));
    const { ctx, stored } = deployment();
    await handlerOf<Record<string, unknown>>(run)(ctx, { federation: 'BWL', only: ['31'], years: [2014], allowShrink: true });
    expect(site.eventsRead).toEqual(['31']);
    expect(stored).toEqual([{ eventId: 'bwl-31', federation: 'BWL', meet: 'British Open 31' }]);
  });

  it('reads this year and last by default, and takes other years only for events it names', () => {
    expect(indexYears(undefined, undefined, 2026)).toEqual([2026, 2025]);
    expect(indexYears([2014, 2014], ['31'], 2026)).toEqual([2014]);
    expect(() => indexYears([2014], undefined, 2026)).toThrow('only for the events named in only');
    expect(() => indexYears([2027], ['31'], 2026)).toThrow('years must name');
    expect(() => indexYears(Array.from({ length: MAX_INDEX_YEARS + 1 }, (_, i) => 2010 + i), ['31'], 2026)).toThrow('years must name');
  });
});

describe("an event whose table only repeats another event's results (#991)", () => {
  const chicagoAndOriginal = (year: string) => (year === '2014' ? [event(1404, '2014-09-27'), event(1161, '2014-02-15')] : []);

  it('is passed over by the backfill, which still stores the original', async () => {
    const site = sport80(chicagoAndOriginal);
    const { ctx, stored, pruned } = deployment();
    await handlerOf<Record<string, unknown>>(backfill)(ctx, { federation: 'USAW', fromYear: 2014 });
    expect(site.eventsRead).toEqual(['1161']);
    expect(stored.map((row) => row.eventId)).toEqual(['1161']);
    expect(pruned.map((row) => row.eventId)).toEqual(['1161']);
  });

  it.each([
    ['in the year it is listed under', { years: [2014] }],
    ['without its year', {}],
  ])('fails a run that asks for it by id %s, naming the original', async (_, years) => {
    const site = sport80((year) => (year === '2026' ? [event(1700, '2026-03-01')] : chicagoAndOriginal(year)));
    const { ctx, stored } = deployment();
    const outcome = await handlerOf<Record<string, unknown>>(run)(ctx, { only: ['1404'], ...years }).then(
      () => null,
      (error: unknown) => describeFailure(error),
    );
    expect(outcome?.failures).toEqual([expect.objectContaining({ source: 'event 1404', error: expect.stringContaining("lists only event 1161's results") })]);
    expect(site.eventsRead).toEqual([]);
    expect(stored).toEqual([]);
  });

  it("does not hide the other federation's event of the same number", async () => {
    sport80(chicagoAndOriginal);
    const { ctx, stored } = deployment();
    await handlerOf<Record<string, unknown>>(run)(ctx, { federation: 'BWL', only: ['1404'], years: [2014] });
    expect(stored.map((row) => row.eventId)).toEqual(['bwl-1404']);
  });
});

describe('the BWL backfill', () => {
  it('reads each routed event once, oldest id first', () => {
    const events = [event(1050, '2025-06-01'), event(1049, '2025-05-01'), event(1050, '2025-06-01'), event(1051, '2025-07-01', false), { action: [{ route: '/events/1052' }] }];
    expect(backfillEvents(events).map((one) => one.event)).toEqual(['British Open 1049', 'British Open 1050']);
  });

  it('walks every year from the first asked for to this one, then reports the events it could not read', async () => {
    const site = sport80((year) => (year === '2025' ? [event(1050, '2025-06-01'), event(1049, '2025-05-01'), event(1050, '2025-06-01')] : [event(1100, '2026-03-01')]), {
      failingTables: ['1100'],
    });
    const { ctx, stored, pruned, scheduled } = deployment();
    const step = handlerOf<Record<string, unknown>>(backfill);
    await step(ctx, { federation: 'BWL', fromYear: 2025 });
    expect(site.eventsRead).toEqual(['1049', '1050']);
    expect(stored.map((row) => row.eventId)).toEqual(['bwl-1049', 'bwl-1050']);
    expect(pruned.map((row) => row.eventId)).toEqual(['bwl-1049', 'bwl-1050']);
    expect(scheduled).toEqual([
      { name: 'scrapers/sport80:backfill', delayMs: 0, args: expect.objectContaining({ federation: 'BWL', fromYear: 2025, year: 2026, offset: 0, stored: 2, failureCount: 0, failures: [] }) },
    ]);

    const outcome = await step(ctx, scheduled[0]!.args).then(
      () => null,
      (error: unknown) => describeFailure(error),
    );
    expect(site.eventsRead).toEqual(['1049', '1050', '1100']);
    expect(scheduled).toHaveLength(1);
    expect(outcome?.error).toContain('sport80 backfill BWL: 1 problem(s)');
    expect(outcome?.failures?.map((failure) => failure.source)).toEqual(['British Open 1100 (event 1100)']);
  });

  it(`retries a step that fails outright ${BACKFILL_ATTEMPTS - 1} times, a minute apart, then stops with the arguments to resume from`, async () => {
    sport80(() => [], { unreachable: true });
    const { ctx, scheduled } = deployment();
    const step = handlerOf<Record<string, unknown>>(backfill);
    const position = { federation: 'BWL', fromYear: 2025, year: 2026, offset: 4 };
    const failedOnce = step(ctx, position);
    await jest.runAllTimersAsync();
    await failedOnce;
    expect(scheduled).toEqual([{ name: 'scrapers/sport80:backfill', delayMs: BACKFILL_RETRY_DELAY_MS, args: { ...position, attempt: 2 } }]);
    const lastAttempt = step(ctx, { ...position, attempt: BACKFILL_ATTEMPTS }).then(
      () => '',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await jest.runAllTimersAsync();
    const stopped = await lastAttempt;
    expect(stopped).toContain(`stopped after ${BACKFILL_ATTEMPTS} attempts`);
    expect(stopped).toContain(JSON.stringify(position));
    expect(scheduled).toHaveLength(1);
  });
});

describe('pruning one federation’s results of an event', () => {
  const row = (name: string, federation: string) => ({ eventId: 'bwl-1049', meet: 'British Open', date: '2026-05-02', name, age: "Men's Senior 94Kg", total: 290, adaptive: false, federation });
  const prune = handlerOf<{ eventId: string; federation?: 'USAW' | 'BWL'; keep: { meet: string; name: string; age: string | null; date: string }[]; allowShrink?: boolean }, { deleted: number; remaining: number; unresolved: number }>(
    pruneEventResults,
  );
  const keep = [{ meet: 'British Open', name: 'Rhys Jones', age: "Men's Senior 94Kg", date: '2026-05-02' }];

  it("deletes the BWL rows the BWL table no longer holds, and never another federation's row of the same id", async () => {
    const store = fakeMutationCtx({ lifting_results: [row('Rhys Jones', 'BWL'), row('Gone Lifter', 'BWL'), row('Also Gone', 'USAW')] });
    expect(await prune(store.ctx, { eventId: 'bwl-1049', federation: 'BWL', keep, allowShrink: true })).toEqual({ deleted: 1, remaining: 0, unresolved: 0 });
    expect(store.rows('lifting_results').map((r) => [r.name, r.federation])).toEqual([
      ['Rhys Jones', 'BWL'],
      ['Also Gone', 'USAW'],
    ]);
  });

  it('prunes USAW rows only when no federation is named', async () => {
    const store = fakeMutationCtx({ lifting_results: [row('Rhys Jones', 'USAW'), row('Gone Lifter', 'BWL'), row('Also Gone', 'USAW')] });
    expect(await prune(store.ctx, { eventId: 'bwl-1049', keep, allowShrink: true })).toEqual({ deleted: 1, remaining: 0, unresolved: 0 });
    expect(store.rows('lifting_results').map((r) => [r.name, r.federation])).toEqual([
      ['Rhys Jones', 'USAW'],
      ['Gone Lifter', 'BWL'],
    ]);
  });

  it('names the federation and the bare Sport80 id in the command a refused prune suggests', async () => {
    const store = fakeMutationCtx({ lifting_results: [row('Rhys Jones', 'BWL'), ...Array.from({ length: 9 }, (_, i) => row(`Gone ${i}`, 'BWL'))] });
    await expect(prune(store.ctx, { eventId: 'bwl-1049', federation: 'BWL', keep })).rejects.toThrow('"federation":"BWL","only":["1049"],"years":[2026]');
  });
});
