import { computeStatsRows, computeMeetResults, meetHasRows, meetPageBudget, nextMeetRow } from '../convex/lib/meetData';
import { INDEX_RANGES_ONE_QUERY_MAY_READ } from '../convex/lib/readBudget';
import { MAX_INCLUDED_FEDERATIONS } from '../convex/lib/federations';
import { readSummaries } from '../convex/lib/history';
import { meetsWithRows } from '../convex/meetNames';
import { attendance, namesPage } from '../convex/meets';
import { qualifyingTotals } from '../convex/reference';
import { athlete, byNames, eliteResults, recent } from '../convex/results';
import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from './fakeDb';
import { distinctMeetsPage } from '../convex/views/meetIndex';

answerPremiumReadsWithoutAPass();

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

type Row = Record<string, unknown>;

const BRITISH_ONLY = 'British Open';
const MIXED = 'Mixed Open';
const USA_ONLY = 'USA Open';

const result = (name: string, meet: string, date: string, federation: string, extra: Row = {}): Row => ({
  eventId: `${federation}|${meet}`,
  meet,
  date,
  name,
  nameKey: name.toLowerCase(),
  age: "Open Women's 71kg",
  snatchBest: 90,
  cjBest: 110,
  total: 200,
  adaptive: false,
  federation,
  ...extra,
});

function world() {
  return fakeMutationCtx({
    meets: [{ name: MIXED, startDate: '2026-04-01', endDate: '2026-04-01' }],
    athletes: [
      { memberId: 'M1', name: 'Ann Lee', age: 30, club: 'Club A', gender: 'Women', weightClass: '71', entryTotal: 190, meet: MIXED, adaptive: false },
      { memberId: 'M2', name: 'Bo Kim', age: 30, club: 'Club A', gender: 'Women', weightClass: '71', entryTotal: 190, meet: MIXED, adaptive: false },
    ],
    lifters: [{ athleteId: 'bwl-150', name: 'Ann Lee', nameKey: 'ann lee', gender: 'Women', birthYear: 1996, wso: 'England', seenAt: '2026-05-02' }],
    lifter_memberships: [{ membership: 'bwl-5150', athleteId: 'bwl-150' }],
    lifting_results: [
      result('Ann Lee', BRITISH_ONLY, '2026-05-02', 'BWL', { total: 250, lifterId: 'bwl-150', lifterMatch: 'history' }),
      result('Bo Kim', MIXED, '2026-04-01', 'BWL'),
      result('Ann Lee', MIXED, '2026-04-01', 'USAW', { total: 210 }),
      result('Ann Lee', USA_ONLY, '2026-01-10', 'USAW', { total: 190 }),
      result('Ann Lee', 'British Winter Open', '2026-02-01', 'BWL', { total: 260 }),
    ],
  });
}

describe('meets hold only the results of federations shown by default', () => {
  it('pages past a meet only BWL results hold, and finds a meet whose first row is BWL by its USAW rows', async () => {
    const store = world();
    const names: string[] = [];
    let last: string | null = null;
    const budget = meetPageBudget();
    for (let step = await nextMeetRow(store.ctx as never, 'lifting_results', { after: last }, budget); step.kind === 'row'; step = await nextMeetRow(store.ctx as never, 'lifting_results', { after: last }, budget)) {
      names.push(step.row.meet);
      expect('federation' in step.row && step.row.federation).toBe('USAW');
      last = step.row.meet;
    }
    expect(names).toEqual([MIXED, USA_ONLY]);
    const page = await handlerOf<Row, { json: string }>(namesPage)(store.ctx, { source: 'results', after: null });
    expect((JSON.parse(page.json) as { meet: string }[]).map((meet) => meet.meet)).toEqual([MIXED, USA_ONLY]);
  });

  it('answers that a meet only BWL results hold has no results', async () => {
    const store = world();
    expect(await meetHasRows(store.ctx as never, 'lifting_results', BRITISH_ONLY)).toBe(false);
    expect(await meetHasRows(store.ctx as never, 'lifting_results', MIXED)).toBe(true);
    expect(await handlerOf<{ meets: string[] }, string[]>(meetsWithRows)(store.ctx, { meets: [BRITISH_ONLY, MIXED, USA_ONLY] })).toEqual([MIXED, USA_ONLY]);
  });

  it("leaves BWL rows out of a meet's results, stats and attendance", async () => {
    const store = world();
    expect((await computeMeetResults(store.ctx as never, MIXED)).map((row) => [row.name, row.federation])).toEqual([['Ann Lee', 'USAW']]);
    expect(await computeMeetResults(store.ctx as never, BRITISH_ONLY)).toEqual([]);
    expect((await computeStatsRows(store.ctx as never, MIXED)).map((row) => row.name)).toEqual(['Ann Lee']);
    const answer = await handlerOf<{ meets: string[] }, { json: string }>(attendance)(store.ctx, { meets: [MIXED] });
    expect(JSON.parse(answer.json)).toEqual([expect.objectContaining({ meet: MIXED, lifters: 1 })]);
  });

  it("reads a lifter's previous best from USAW results only", async () => {
    const store = world();
    const [row] = await computeStatsRows(store.ctx as never, MIXED);
    expect(row).toMatchObject({ total: 210, previous_best: 190 });
  });

  it.each([false, true])("keeps a lifter's own unlinked results in their previous best (a British lifter of the same name: %s) (#879)", async (british) => {
    const store = fakeMutationCtx({
      athletes: [{ memberId: 'M1', name: 'Ann Lee', age: 30, club: 'Club A', gender: 'Women', weightClass: '71', entryTotal: 190, meet: MIXED, adaptive: false }],
      lifting_results: [
        result('Ann Lee', MIXED, '2026-04-01', 'USAW', { total: 200, lifterId: '77' }),
        result('Ann Lee', USA_ONLY, '2026-01-10', 'USAW', { total: 190, lifterId: '77' }),
        result('Ann Lee', 'Old USA Open', '2025-01-10', 'USAW', { total: 210, soleLifterId: '77' }),
        ...(british ? [result('Ann Lee', BRITISH_ONLY, '2025-05-02', 'BWL', { total: 250, lifterId: 'bwl-150' })] : []),
      ],
    });
    const [row] = await computeStatsRows(store.ctx as never, MIXED);
    expect(row).toMatchObject({ total: 200, previous_best: 210 });
  });
});

describe("an athlete's summary and history answers", () => {
  it('summarize only the results shown by default', async () => {
    const store = world();
    const summary = (await readSummaries(store.ctx as never, ['ann lee', 'bo kim'])) as Map<string, { latest: { meet: string }[]; marks: unknown[] }>;
    expect(summary.get('ann lee')?.latest.map((row) => row.meet)).toEqual([MIXED]);
    expect(summary.get('ann lee')?.marks).toHaveLength(2);
    expect(summary.get('bo kim')).toEqual({ latest: [], marks: [] });
  });

  it('leave BWL rows out of results:byNames and results:recent', async () => {
    const store = world();
    const named = await handlerOf<Row, { json: string }>(byNames)(store.ctx, { names: ['Ann Lee', 'Bo Kim'] });
    expect((JSON.parse(named.json) as { meet: string }[]).map((row) => row.meet).sort()).toEqual([MIXED, USA_ONLY]);
    const latest = await handlerOf<Row, { json: string }>(byNames)(store.ctx, { names: ['Ann Lee'], latestOnly: true });
    expect((JSON.parse(latest.json) as { meet: string }[]).map((row) => row.meet)).toEqual([MIXED]);
    const since = await handlerOf<Row, { json: string }>(recent)(store.ctx, { names: ['Ann Lee', 'Bo Kim'], cutoffDate: '2026-03-01' });
    expect((JSON.parse(since.json) as { meet: string }[]).map((row) => row.meet)).toEqual([MIXED]);
  });
});

describe('results:athlete for a BWL lifter', () => {
  const ask = (args: Row) => handlerOf<Row, { kind: string; lifter?: { id: string } | null; json?: string }>(athlete)(world().ctx, args);
  const meets = (answer: { json?: string }) => (JSON.parse(answer.json ?? '[]') as { meet: string }[]).map((row) => row.meet);

  it('answers 404 for a bwl- lifter id unless BWL is asked for', async () => {
    await expect(ask({ name: 'Ann Lee', lifter: 'bwl-150' })).rejects.toMatchObject({ data: { status: 404 } });
    const answer = await ask({ name: 'Ann Lee', lifter: 'bwl-150', includeFederations: ['bwl'] });
    expect(answer.lifter?.id).toBe('bwl-150');
    expect(meets(answer)).toEqual([BRITISH_ONLY]);
  });

  it("ignores a BWL membership and keeps BWL rows out of the name's history unless BWL is asked for", async () => {
    const hidden = await ask({ name: 'Ann Lee', membership: 'bwl-5150' });
    expect(hidden.lifter).toBeNull();
    expect(meets(hidden)).toEqual([MIXED, USA_ONLY]);
    const shown = await ask({ name: 'Ann Lee', membership: 'bwl-5150', includeFederations: ['BWL'] });
    expect(shown.lifter?.id).toBe('bwl-150');
  });

  it(`refuses more than ${MAX_INCLUDED_FEDERATIONS} federations to include`, async () => {
    const many = Array.from({ length: MAX_INCLUDED_FEDERATIONS + 1 }, (_, i) => `F${i}`);
    await expect(ask({ name: 'Ann Lee', includeFederations: many })).rejects.toMatchObject({ data: { status: 400 } });
    await expect(ask({ name: 'Ann Lee', includeFederations: many.slice(1) })).resolves.toMatchObject({ kind: expect.any(String) });
  });
});

describe('deciding whether a meet has results shown by default', () => {
  it('reads a bounded number of documents however many BWL rows the meet holds', async () => {
    const store = fakeMutationCtx({
      lifting_results: Array.from({ length: 300 }, (_, i) => result(`Lifter ${i}`, BRITISH_ONLY, '2026-05-02', 'BWL')),
    });
    const before = store.reads.count;
    expect(await meetHasRows(store.ctx as never, 'lifting_results', BRITISH_ONLY)).toBe(false);
    expect(store.reads.count - before).toBeLessThan(5);
  });

  it('finds the USAW rows of a meet whatever federations sort before and after BWL', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Ann Lee', MIXED, '2026-04-01', 'BWL'),
        result('Bo Kim', MIXED, '2026-04-01', 'USAMW'),
        result('Cy Day', USA_ONLY, '2026-04-01', 'BWL'),
        result('Di Fox', USA_ONLY, '2026-04-01', 'AAU'),
        { ...result('Ed Gray', 'Unlabelled Open', '2026-04-01', 'BWL'), federation: undefined },
      ],
    });
    expect(await meetHasRows(store.ctx as never, 'lifting_results', MIXED)).toBe(true);
    expect(await meetHasRows(store.ctx as never, 'lifting_results', USA_ONLY)).toBe(true);
    expect(await meetHasRows(store.ctx as never, 'lifting_results', 'Unlabelled Open')).toBe(true);
  });
});

describe('reference:qualifyingTotals for one event', () => {
  const totals = handlerOf<Record<string, unknown>, { json: string }>(qualifyingTotals);
  const rowsOf = async (args: Record<string, unknown>) => (JSON.parse((await totals(store.ctx, args)).json) as Row[]).map((row) => [row.federation, row.qualifying_total]);
  const store = fakeMutationCtx({
    qualifying_totals: [
      { eventName: 'Shared Open', gender: 'Men', ageCategory: 'Senior', weightClass: '94kg', qualifyingTotal: 250 },
      { eventName: 'Shared Open', federation: 'BWL', gender: 'Men', ageCategory: 'Senior', weightClass: '94kg', qualifyingTotal: 260, invitationTotal: 300 },
    ],
  });

  it('answers only the federation asked for when the event is named too', async () => {
    expect(await rowsOf({ event: 'Shared Open', federation: 'BWL' })).toEqual([['BWL', 260]]);
    expect(await rowsOf({ event: 'Shared Open', federation: 'usaw' })).toEqual([['USAW', 250]]);
  });
});

describe("a WSO elite list's lifters", () => {
  it('are told apart by their USAW results alone, so a BWL lifter of the same name changes nothing', async () => {
    const store = fakeMutationCtx({
      lifting_results: [
        result('Ann Lee', USA_ONLY, '2026-04-01', 'USAW', { lifterId: '30001', lifterMatch: 'history' }),
        result('Ann Lee', BRITISH_ONLY, '2026-05-02', 'BWL', { lifterId: 'bwl-150', lifterMatch: 'history' }),
      ],
    });
    const answer = await handlerOf<Record<string, unknown>, string>(eliteResults)(store.ctx, { keys: ['ann lee'], from: '2026-01-01', to: '2026-12-31' });
    expect(JSON.parse(answer)).toEqual([['ann lee', expect.objectContaining({ sole: '30001', linked: true })]]);
  });
});

describe('paging past meets only hidden results hold', () => {
  const HIDDEN_RUN = Math.ceil(INDEX_RANGES_ONE_QUERY_MAY_READ / 3) + 200;
  const hiddenMeet = (run: string, i: number) => `${run} British Meet ${String(i).padStart(4, '0')}`;

  function longHiddenRuns() {
    const hidden = ['A', 'C'].flatMap((run) => Array.from({ length: HIDDEN_RUN }, (_, i) => result('Ann Lee', hiddenMeet(run, i), '2026-05-02', 'BWL')));
    const fake = fakeMutationCtx({ lifting_results: [...hidden, result('Ann Lee', 'B USA Open', '2026-05-02', 'USAW'), result('Ann Lee', 'D USA Open', '2026-05-02', 'USAW')] });
    const ranges = { count: 0 };
    const ctx = { ...fake.ctx, db: { ...fake.ctx.db, query: (table: string) => (ranges.count++, fake.ctx.db.query(table)) } };
    return { ctx, ranges };
  }

  async function pagedThrough<Page>(read: (after: string | null) => Promise<Page>, next: (page: Page) => string | null, ranges: { count: number }) {
    const pages: Page[] = [];
    let after: string | null = null;
    do {
      ranges.count = 0;
      const page = await read(after);
      expect(ranges.count).toBeLessThan(4096);
      pages.push(page);
      after = next(page);
    } while (after !== null && pages.length < 10);
    return pages;
  }

  it('ends a results meet names page early, within the index ranges Convex allows, and the next page carries on', async () => {
    const { ctx, ranges } = longHiddenRuns();
    const pages = await pagedThrough(
      async (after) => await handlerOf<Row, { json: string; next: string | null }>(namesPage)(ctx, { source: 'results', after }),
      (page) => page.next,
      ranges,
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.at(-1)?.next).toBeNull();
    expect(pages.flatMap((page) => (JSON.parse(page.json) as { meet: string }[]).map((meet) => meet.meet))).toEqual(['B USA Open', 'D USA Open']);
  });

  it('ends a distinct meets page early, within the index ranges Convex allows, and the next page carries on', async () => {
    const { ctx, ranges } = longHiddenRuns();
    const pages = await pagedThrough(
      async (after) => await handlerOf<Row, { meets: string[]; after: string | null }>(distinctMeetsPage)(ctx, { table: 'lifting_results', after }),
      (page) => page.after,
      ranges,
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.at(-1)?.after).toBeNull();
    expect(pages.flatMap((page) => page.meets)).toEqual(['B USA Open', 'D USA Open']);
  });

  it('reads no hidden meet past a names page before bound', async () => {
    const { ctx, ranges } = longHiddenRuns();
    const page = await handlerOf<Row, { json: string; next: string | null }>(namesPage)(ctx, { source: 'results', after: 'B USA Open', before: 'C British Meet 0001' });
    expect(page).toEqual({ json: '[]', next: null });
    expect(ranges.count).toBeLessThan(10);
  });
});
