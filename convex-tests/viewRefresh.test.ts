import { getFunctionName } from 'convex/server';
import * as meetNames from '../convex/meetNames';
import * as views from '../convex/views';
import { rebuildMeet } from '../convex/views/rebuild';
import { upsertLiftingResults } from '../convex/ingest';
import { backfillNameKeys } from '../convex/migrations';
import { MEET_INDEX_VIEW, meetKey, natKey, RESULT_NAMES_VIEW, SEARCH_SHARD_SIZES_VIEW, searchShardKey } from '../convex/lib/viewKeys';
import { search } from '../convex/results';
import { live } from '../convex/parity';
import { jsonChunks, readViewJsonAnyAge, readViewTextAnyAge, textChunks, writeView } from '../convex/lib/views';
import { fakeDb, handlerOf } from './support/fakeDb';
import { runHandler } from '../convex/lib/effects';
import { computeStats, currentStats } from '../convex/lib/clubStats';
import { INDEX_RANGES_ONE_QUERY_MAY_READ } from '../convex/lib/readBudget';
import { INLINE_TIMELINES, readTimelinesView } from '../convex/lib/meetData';
import { TIMELINE_READ_BATCH } from '../convex/lib/meetReads';
import { itemAt } from '../convex/lib/json';
import { normalizeName } from '../convex/lib/names';
import { entrant, result } from './support/timelineWorld';

const STAMP = [{ table: 'lifting_results', version: 1 }];
type Stub = (args: Record<string, unknown>) => unknown;

function harness(initial: Record<string, Record<string, unknown>[]> = {}, stubs: Record<string, Stub> = {}) {
  const fake = fakeDb(initial);
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const scheduled: { name: string; args: Record<string, unknown> }[] = [];
  const scheduler = {
    runAfter: jest.fn(async (_delay: number, ref: unknown, args: Record<string, unknown>) => {
      scheduled.push({ name: getFunctionName(ref as never), args });
    }),
  };
  const run = async (ref: unknown, args: Record<string, unknown> = {}): Promise<unknown> => {
    const name = getFunctionName(ref as never).replace(/^views:/, '');
    calls.push({ name, args });
    if (stubs[name]) return await stubs[name](args);
    const fn = name.startsWith('meetNames:')
      ? (meetNames as Record<string, unknown>)[name.slice('meetNames:'.length)]
      : (views as Record<string, unknown>)[name];
    return await handlerOf<Record<string, unknown>>(fn)(ctx, args);
  };
  const ctx = { db: fake.db, scheduler, runQuery: run, runMutation: run, runAction: run };
  const called = (name: string) => calls.filter((c) => c.name === name).map((c) => c.args);
  const hints = () => fake.rows('view_hints').map((h) => `${h.kind}:${h.key}`).sort();
  return { ctx, fake, calls, called, scheduled, hints, run };
}

const hint = (kind: string, key: string, since?: string) => ({ kind, key, seq: 0, updatedAt: 1, ...(since ? { since } : {}) });
const nat = (age: string) => JSON.stringify(['USAW', age]);

const builders = (overrides: Record<string, Stub> = {}): Record<string, Stub> => ({
  buildNat: () => 1,
  buildMeet: () => ({}),
  buildMeetTimelines: () => 0,
  statsBuildPlan: () => ({ sources: STAMP, wanted: [], members: [] }),
  buildMeetStats: () => 0,
  buildReferenceTables: () => null,
  buildClubs: () => null,
  buildWso: () => 0,
  ...overrides,
});

async function refresh(h: ReturnType<typeof harness>) {
  return (await handlerOf(views.refresh)(h.ctx, {})) as Record<string, number>;
}

async function seedMeets(h: ReturnType<typeof harness>, rosters: Record<string, { keys: string[]; statsMeta?: string }>) {
  const ctx = h.ctx as never;
  await writeView(ctx, MEET_INDEX_VIEW, jsonChunks(Object.keys(rosters).sort()), []);
  for (const [meet, { keys, statsMeta }] of Object.entries(rosters)) {
    await writeView(ctx, meetKey(meet, 'keys'), jsonChunks(keys), STAMP);
    if (statsMeta !== undefined) await writeView(ctx, meetKey(meet, 'stats'), jsonChunks([['club_counts', []]]), STAMP, { meta: statsMeta });
  }
}

const JUNE_OPEN = { name: 'June Open', startDate: '2026-06-20', endDate: '2026-06-21', venueName: 'Hall', venueStreet: '1 Main St', venueCity: 'Orlando', venueState: 'FL', venueZip: '32801' };

describe('targeted refresh', () => {
  it('sends every hint kind to the builder of each view it can change, and only then consumes it', async () => {
    const h = harness(
      {
        meets: [{ name: 'Known Meet' }],
        view_hints: [
          hint('nat', nat('Open')),
          hint('meet', 'Known Meet'),
          hint('athlete', 'ann lee'),
          hint('table', 'records'),
          hint('adaptive', '1'),
          hint('table', 'athletes'),
          hint('table', 'wso_records'),
          hint('name', 'Ann Lee'),
        ],
      },
      builders({ syncResultNames: () => null, pendingShardChanges: () => [] }),
    );
    await seedMeets(h, { 'Known Meet': { keys: ['bo kim'] }, 'Roster Meet': { keys: ['ann lee'] } });
    expect(await refresh(h)).toMatchObject({ failed: 0, deferred: 0 });
    expect(h.called('buildNat')).toEqual([{ federation: 'USAW', ageCategory: 'Open' }]);
    expect(h.called('buildMeet')).toEqual([{ meet: 'Known Meet' }]);
    expect(h.called('buildMeetTimelines').map((a) => a.meet).sort()).toEqual(['Known Meet', 'Roster Meet']);
    expect(h.called('statsBuildPlan').map((a) => a.meet).sort()).toEqual(['Known Meet', 'Roster Meet']);
    expect(h.called('buildReferenceTables')).toHaveLength(1);
    expect(h.called('buildClubs')).toHaveLength(1);
    expect(h.called('buildWso')).toHaveLength(1);
    expect(h.called('syncResultNames')).toEqual([{ names: ['Ann Lee'] }]);
    expect(h.hints()).toEqual([]);
  });

  it('starts a full rebuild instead when the hints overflow, and builds nothing itself', async () => {
    const h = harness({ view_hints: Array.from({ length: 2001 }, (_, i) => hint('meet', `Meet ${i}`)) }, builders());
    expect(await refresh(h)).toEqual({ full: 1 });
    expect(h.called('buildMeet')).toEqual([]);
    expect(h.scheduled.filter((s) => s.name === 'views:rebuildStage').map((s) => s.args.stage)).toEqual(['scan']);
    expect(h.hints()).toHaveLength(2001);
  });

  it('handles a backlog of cheap hints a page per refresh, never with a full rebuild (#215)', async () => {
    const backlog = Array.from({ length: 2000 }, (_, i) => [hint('athlete', `lifter ${i}`), hint('name', `Lifter ${i}`)]).flat();
    const h = harness({ view_hints: backlog }, builders({ syncResultNames: () => null, pendingShardChanges: () => [] }));
    await seedMeets(h, { 'Roster Meet': { keys: ['lifter 1', 'lifter 3999'] } });
    const first = await refresh(h);
    expect(first).toMatchObject({ hints: 3500, more: 1, deferred: 0 });
    expect(h.hints()).toHaveLength(500);
    expect(h.scheduled.map((s) => s.name)).toEqual(['views:refresh']);
    expect(await handlerOf(views.refresh)(h.ctx, itemAt(h.scheduled, 0).args)).toMatchObject({ hints: 500, deferred: 0 });
    expect(h.hints()).toEqual([]);
    expect(h.calls.some((c) => c.name === 'rebuildStage')).toBe(false);
    expect(h.scheduled.filter((s) => s.name === 'views:rebuildStage')).toEqual([]);
  });

  it('pages past a full page of hints whose builds keep failing, so later ones are built (#215)', async () => {
    const failing = Array.from({ length: 3500 }, (_, i) => ({ ...hint('nat', nat(`Broken ${i}`)), retry: true }));
    const h = harness(
      { view_hints: [...failing, hint('table', 'records')] },
      builders({ buildNat: () => { throw new Error('still broken'); } }),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await refresh(h)).toMatchObject({ hints: 3500, handled: 0, more: 1 });
    expect(h.called('buildReferenceTables')).toHaveLength(0);
    const next = h.scheduled.find((s) => s.name === 'views:refresh' && s.args.after !== undefined)!;
    expect(next).toBeDefined();
    expect(await handlerOf(views.refresh)(h.ctx, next.args)).toMatchObject({ hints: 1, failed: 0 });
    error.mockRestore();
    expect(h.called('buildReferenceTables')).toHaveLength(1);
    expect(h.hints()).toHaveLength(3500);
    expect(h.hints()).not.toContain('table:records');
  });

  it('waits for a running rebuild, keeping the hints for after it', async () => {
    const h = harness(
      {
        view_hints: [hint('meet', 'Known Meet')],
        view_state: [{ name: 'refresh', scheduled: false, baseline: [], rebuilding: true, rebuildHeartbeat: Date.now() }],
      },
      builders(),
    );
    expect(await refresh(h)).toEqual({ waiting: 1 });
    expect(h.called('buildMeet')).toEqual([]);
    expect(h.hints()).toEqual(['meet:Known Meet']);
  });

  it('keeps the hints of a build that fails and deletes the rest', async () => {
    const h = harness(
      { view_hints: [hint('nat', nat('Open')), hint('nat', nat('Youth')), hint('table', 'records'), hint('table', 'meets')] },
      builders({
        buildNat: ({ ageCategory }) => {
          if (ageCategory === 'Youth') throw new Error('too many reads');
          return 1;
        },
      }),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const result = await refresh(h);
    error.mockRestore();
    expect(result).toMatchObject({ failed: 1, deferred: 0 });
    expect(h.hints()).toEqual([`nat:${nat('Youth')}`]);
    expect(h.called('buildReferenceTables')).toHaveLength(1);
    expect(itemAt(h.fake.rows('view_state'), 0).refreshLease).toBeUndefined();
  });

  it('rebuilds hinted meets, drops the views of meets with no row or roster, and keeps the meet index', async () => {
    const h = harness(
      {
        meets: [{ name: 'Spring Open' }, { name: 'New Meet' }],
        athletes: [{ meet: 'Roster Only', name: 'Ada', club: '' }],
        view_hints: [hint('meet', 'Spring Open'), hint('meet', 'New Meet'), hint('meet', 'Ghost Meet')],
      },
      builders(),
    );
    await writeView(h.ctx as never, meetKey('Ghost Meet', 'schedule'), jsonChunks([]), STAMP);
    await refresh(h);
    expect(h.called('buildMeet').map((a) => a.meet).sort()).toEqual(['New Meet', 'Spring Open']);
    expect(await readViewJsonAnyAge(h.ctx as never, meetKey('Ghost Meet', 'schedule'))).toBeNull();
    expect(JSON.parse((await readViewJsonAnyAge(h.ctx as never, MEET_INDEX_VIEW)) ?? 'null')).toEqual(['New Meet', 'Roster Only', 'Spring Open']);
    expect(h.hints()).toEqual([]);
  });

  it('rebuilds an athlete’s timelines in every meet listing them, and stats only where the change is earlier', async () => {
    const h = harness({ view_hints: [hint('athlete', 'ada', '2026-05-01')] }, builders());
    await seedMeets(h, {
      'April Open': { keys: ['ada', 'bo'], statsMeta: '2026-04-05' },
      'June Open': { keys: ['ada'], statsMeta: '2026-06-01' },
      'Bo Only': { keys: ['bo'], statsMeta: '2026-06-01' },
    });
    await refresh(h);
    expect(h.called('buildMeetTimelines').map((a) => a.meet).sort()).toEqual(['April Open', 'June Open']);
    expect(h.called('statsBuildPlan').map((a) => a.meet)).toEqual(['June Open']);
    expect(h.hints()).toEqual([]);
  });

  it('rebuilds the timelines of only the changed athletes each meet lists, and a hinted meet’s from its whole roster', async () => {
    const h = harness(
      {
        meets: [{ name: 'Hinted Open' }],
        view_hints: [hint('meet', 'Hinted Open'), hint('athlete', 'ada', '2026-05-01'), hint('athlete', 'bo', '2026-05-02'), hint('athlete', 'not entered')],
      },
      builders(),
    );
    await seedMeets(h, { 'April Open': { keys: ['ada', 'bo', 'cy'] }, 'Bo Only': { keys: ['bo', 'cy'] }, 'Cy Only': { keys: ['cy'] }, 'Hinted Open': { keys: ['ada', 'cy'] } });
    await refresh(h);
    expect(h.called('buildMeetTimelines')).toEqual([{ meet: 'Hinted Open' }, { meet: 'April Open', changed: ['ada', 'bo'] }, { meet: 'Bo Only', changed: ['bo'] }]);
    expect(h.hints()).toEqual([]);
  });

  it('keeps an athlete’s hint a result renewed while the timelines were being built, and the next refresh adds that result', async () => {
    const live: Record<string, Stub> = {};
    const h = harness({ athletes: ['Ada', 'Bo'].map((name) => entrant(name, 'June Open')) }, live);
    const add = (name: string, date: string, total: number) => handlerOf(upsertLiftingResults)(h.ctx, { rows: [{ eventId: date, meet: `Meet of ${date}`, name, date, federation: 'USAW', adaptive: false, total }] });
    const pointsStored = async () => {
      const [, ...timelines] = JSON.parse((await readViewJsonAnyAge(h.ctx as never, meetKey('June Open', 'timelines'))) ?? '[]') as [string, [string, number, number, number][]][];
      return timelines.map(([key, points]) => [key, points.map(([, , , total]) => total)]);
    };
    const [first, second, third] = [30, 20, 10].map((days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)) as [string, string, string];
    await writeView(h.ctx as never, MEET_INDEX_VIEW, jsonChunks(['June Open']), []);
    await runHandler(rebuildMeet(h.ctx as never, 'June Open'));
    await add('Ada', first, 100);
    const { buildMeetTimelines: build } = views;
    live.buildMeetTimelines = async (args) => {
      const built = await handlerOf(build)(h.ctx, args);
      if (args.meet === 'June Open' && h.called('buildMeetTimelines').length === 2) {
        await add('Ada', second, 110);
        await add('Bo', third, 120);
      }
      return built;
    };
    await refresh(h);
    expect(h.called('buildMeetTimelines')).toEqual([{ meet: 'June Open' }, { meet: 'June Open', changed: ['ada'] }]);
    expect(await pointsStored()).toEqual([['ada', [100]], ['bo', []]]);
    expect(h.hints()).toEqual(expect.arrayContaining(['athlete:ada', 'athlete:bo']));
    await refresh(h);
    expect(h.called('buildMeetTimelines')).toHaveLength(3);
    expect(await pointsStored()).toEqual([['ada', [100, 110]], ['bo', [120]]]);
    expect(h.hints()).toEqual([]);
  });

  it('gives a meet whose roster changed the timelines of its new entrant, though a result of another entrant changed too', async () => {
    const h = harness({ meets: [JUNE_OPEN], athletes: [entrant('Ada', 'June Open')], lifting_results: [] });
    await writeView(h.ctx as never, MEET_INDEX_VIEW, jsonChunks(['June Open']), []);
    await runHandler(rebuildMeet(h.ctx as never, 'June Open'));
    await h.fake.db.insert('athletes', entrant('Bo', 'June Open'));
    for (const row of [hint('meet', 'June Open'), hint('athlete', 'ada')]) await h.fake.db.insert('view_hints', row);
    await refresh(h);
    expect(h.called('buildMeetTimelines')).toEqual([{ meet: 'June Open' }, { meet: 'June Open' }]);
    expect(JSON.parse((await readViewJsonAnyAge(h.ctx as never, meetKey('June Open', 'timelines'))) ?? '[]')).toEqual([['names', ['Ada', 'Bo']], ['ada', []], ['bo', []]]);
  });

  it('keeps the hints of athletes on a roster whose rebuild failed', async () => {
    const h = harness(
      { view_hints: [hint('athlete', 'ada', '2020-01-01'), hint('athlete', 'bo', '2020-01-01')] },
      builders({
        buildMeetTimelines: ({ meet }) => {
          if (meet === 'Bad Meet') throw new Error('document too large');
          return 0;
        },
      }),
    );
    await seedMeets(h, { 'Bad Meet': { keys: ['ada'] }, 'Good Meet': { keys: ['ada', 'bo'] } });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await refresh(h)).toMatchObject({ failed: 1 });
    error.mockRestore();
    expect(h.hints()).toEqual(['athlete:ada']);
  });

  it('stops at its time budget, keeps what it did not reach, and queues another refresh', async () => {
    let now = 1_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const h = harness(
      { view_hints: [hint('nat', nat('Open')), hint('nat', nat('Youth')), hint('table', 'records')] },
      builders({
        buildNat: () => {
          now += 4 * 60 * 1000;
          return 1;
        },
      }),
    );
    const result = await refresh(h);
    clock.mockRestore();
    expect(result).toMatchObject({ deferred: 1, failed: 0 });
    expect(h.called('buildNat')).toHaveLength(1);
    expect(h.hints()).toEqual([`nat:${nat('Youth')}`, 'table:records']);
    expect(h.scheduled.map((s) => s.name)).toContain('views:refresh');
  });

  it('keeps a hint a write renewed while its view was being built', async () => {
    const h: ReturnType<typeof harness> = harness(
      { view_hints: [hint('nat', nat('Open')), hint('nat', nat('Youth'))] },
      builders({
        buildNat: async ({ ageCategory }) => {
          const row = h.fake.docs('view_hints').find((r) => r.key === nat('Open'));
          if (ageCategory === 'Open' && row) await h.fake.db.patch(row._id, { seq: 1, updatedAt: 2 });
          return 1;
        },
      }),
    );
    await refresh(h);
    expect(h.hints()).toEqual([`nat:${nat('Open')}`]);
  });

  it('retries a rebuild’s failed builds in a targeted refresh, however many, and alerts until they succeed', async () => {
    const failed = Array.from({ length: 2001 }, (_, i) => ({ ...hint('nat', nat(`Class ${i}`)), retry: true }));
    const h = harness(
      { view_hints: failed, view_state: [{ name: 'refresh', scheduled: false, baseline: [], rebuildFailures: 3 }] },
      builders({ buildNat: ({ ageCategory }) => { if (ageCategory === 'Class 0') throw new Error('still broken'); return 1; } }),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(handlerOf(views.refreshJob)(h.ctx, {})).rejects.toThrow('the last full rebuild could not build 3 group(s)');
    expect(h.called('buildNat')).toHaveLength(2001);
    expect(h.scheduled.some((s) => s.name === 'views:rebuildStage')).toBe(false);
    expect(h.hints()).toEqual([`nat:${nat('Class 0')}`]);
    const ok = harness({ view_hints: h.fake.rows('view_hints'), view_state: h.fake.rows('view_state') }, builders());
    await handlerOf(views.refreshJob)(ok.ctx, {});
    error.mockRestore();
    expect(itemAt(ok.fake.rows('view_state'), 0).rebuildFailures).toBeUndefined();
  });

  it('only fails the hourly job when a build failed', async () => {
    const h = harness({ view_hints: [hint('nat', nat('Open'))] }, builders({ buildNat: () => { throw new Error('boom'); } }));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(handlerOf(views.refreshJob)(h.ctx, {})).rejects.toThrow('1 view build(s) failed');
    error.mockRestore();
  });
});

describe('a refresh racing bulk writes (OCC conflicts on view_hints, 2026-12-20)', () => {
  const CONFLICT = 'Documents read from or written to the "view_hints" table changed while this mutation was being run and on every subsequent retry.';

  function watchMutationReads(h: ReturnType<typeof harness>) {
    const hintReadsInMutations: string[] = [];
    let mutation: string | null = null;
    const runMutation = h.ctx.runMutation;
    h.ctx.runMutation = async (ref: unknown, args: Record<string, unknown> = {}) => {
      const outer = mutation;
      mutation = getFunctionName(ref as never);
      try {
        return await runMutation(ref, args);
      } finally {
        mutation = outer;
      }
    };
    const query = h.fake.db.query;
    h.ctx.db.query = (table: string) => {
      if (table === 'view_hints' && mutation !== null) hintReadsInMutations.push(mutation);
      return query(table);
    };
    return hintReadsInMutations;
  }

  it('reads the pending hints in a query, so a write inserting or renewing a hint meanwhile cannot conflict with it', async () => {
    const h = harness(
      {
        meets: [{ name: 'Known Meet' }],
        view_hints: [hint('nat', nat('Open')), hint('meet', 'Known Meet'), hint('table', 'records'), hint('name', 'Ann Lee')],
      },
      builders({ syncResultNames: () => null, pendingShardChanges: () => [] }),
    );
    await seedMeets(h, { 'Known Meet': { keys: ['ann lee'] } });
    const hintReadsInMutations = watchMutationReads(h);
    expect(await refresh(h)).toMatchObject({ hints: 4, failed: 0, kept: 0 });
    expect(h.called('pendingHints')).toEqual([{}]);
    expect(hintReadsInMutations).toEqual([]);
    expect(h.hints()).toEqual([]);
  });

  it('keeps only the hint a write kept renewing while it was deleted, deletes the rest, and queues another refresh for it', async () => {
    const real = handlerOf<{ hints: { id: string; seq: number }[] }>(views.deleteHints);
    const h: ReturnType<typeof harness> = harness(
      { view_hints: [hint('table', 'records'), hint('table', 'athletes'), hint('table', 'wso_records'), hint('table', 'meets')] },
      builders({
        deleteHints: async (args) => {
          const hot = h.fake.docs('view_hints').find((row) => row.key === 'records');
          const batch = args.hints as { id: string; seq: number }[];
          if (hot && batch.some((ref) => ref.id === hot._id)) throw new Error(CONFLICT);
          return await real(h.ctx, { hints: batch });
        },
      }),
    );
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await refresh(h);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(result).toMatchObject({ failed: 0, kept: 1, deferred: 0 });
    expect(h.hints()).toEqual(['table:records']);
    expect(h.called('queueRefresh')).toHaveLength(1);
    expect(h.scheduled.map((s) => s.name)).toEqual(['views:refresh']);
    expect(itemAt(h.fake.rows('view_state'), 0)).toMatchObject({ scheduled: true });
  });

  it('finds the renewed hint in a full batch by halving it, deleting every other hint', async () => {
    const real = handlerOf<{ hints: { id: string; seq: number }[] }>(views.deleteHints);
    const names = Array.from({ length: 40 }, (_, i) => hint('name', `Lifter ${i}`));
    const h: ReturnType<typeof harness> = harness(
      { view_hints: names },
      builders({
        syncResultNames: () => null,
        pendingShardChanges: () => [],
        deleteHints: async (args) => {
          const hot = h.fake.docs('view_hints').find((row) => row.key === 'Lifter 17');
          const batch = args.hints as { id: string; seq: number }[];
          if (hot && batch.some((ref) => ref.id === hot._id)) throw new Error(CONFLICT);
          return await real(h.ctx, { hints: batch });
        },
      }),
    );
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await refresh(h)).toMatchObject({ handled: 39, kept: 1 });
    warn.mockRestore();
    expect(h.hints()).toEqual(['name:Lifter 17']);
    expect(h.called('deleteHints').length).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(names.length)) + 1);
  });

  it('keeps a batch whose delete failed for another reason whole, without halving it, and queues another refresh', async () => {
    const names = Array.from({ length: 40 }, (_, i) => hint('name', `Lifter ${i}`));
    const h = harness(
      { view_hints: names },
      builders({
        syncResultNames: () => null,
        pendingShardChanges: () => [],
        deleteHints: () => {
          throw new Error('Your request couldn\'t be completed. Try again later.');
        },
      }),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await refresh(h)).toMatchObject({ handled: 0, kept: 40 });
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
    expect(h.called('deleteHints')).toHaveLength(1);
    expect(h.hints()).toHaveLength(40);
    expect(h.scheduled.map((s) => s.name)).toEqual(['views:refresh']);
  });

  it('schedules another refresh when beginning one fails, so a conflict never ends the chain of refreshes', async () => {
    const h = harness(
      { view_hints: [hint('table', 'records')], view_state: [{ name: 'refresh', scheduled: true, baseline: [] }] },
      builders({
        beginRefresh: () => {
          throw new Error(CONFLICT);
        },
      }),
    );
    await expect(refresh(h)).rejects.toThrow('view_hints');
    expect(h.scheduled.map((s) => s.name)).toEqual(['views:refresh']);
    expect(h.hints()).toEqual(['table:records']);
  });
});

describe('the lease one refresh or rebuild holds at a time', () => {
  const failed = new Error('the database is down');
  const failing = (name: string) => harness({ view_hints: [hint('table', 'records')] }, builders({ [name]: () => Promise.reject(failed) }));
  const lease = (h: ReturnType<typeof harness>) => h.fake.rows('view_state').map((state) => state.refreshLease);

  it('is held while a refresh builds, and released when it ends', async () => {
    const held: unknown[] = [];
    const h = harness({ view_hints: [hint('table', 'records')] }, builders({ buildReferenceTables: () => held.push(...lease(h)) }));
    expect(await refresh(h)).toMatchObject({ handled: 1 });
    expect(held).toEqual([expect.any(Number)]);
    expect(lease(h)).toEqual([undefined]);
  });

  it.each(['pendingHints', 'clearRebuildFailures'])('is released when a refresh ends in the failure of %s, which it passes on unchanged', async (name) => {
    const h = failing(name);
    await expect(refresh(h)).rejects.toBe(failed);
    expect(h.called('releaseRefresh')).toHaveLength(1);
    expect(lease(h)).toEqual([undefined]);
  });

  it('is released when a full rebuild cannot start, and when one already runs', async () => {
    const h = failing('queueRefresh');
    await expect(handlerOf(views.rebuildAll)(h.ctx, {})).rejects.toBe(failed);
    expect(lease(h)).toEqual([undefined]);
    expect(await handlerOf(views.rebuildAll)(h.ctx, {})).toContain('already running');
    expect(lease(h)).toEqual([undefined]);
  });

  it('fails the refresh when it cannot be released, so the failure is seen', async () => {
    await expect(refresh(failing('releaseRefresh'))).rejects.toBe(failed);
  });

  it('makes a second refresh wait its turn, without releasing it for the first', async () => {
    const h = harness({ view_state: [{ name: 'refresh', scheduled: false, baseline: [], refreshLease: Date.now() }], view_hints: [hint('table', 'records')] }, builders());
    expect(await refresh(h)).toEqual({ busy: 1 });
    expect(await handlerOf(views.rebuildAll)(h.ctx, {})).toContain('a refresh is running');
    expect(h.called('releaseRefresh')).toEqual([]);
    expect(h.scheduled.map((s) => s.name)).toEqual(['views:refresh', 'views:rebuildAll']);
  });
});

it('logs the error a view build failed with, in a refresh and in a full rebuild', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const failed = new Error('too many reads');
  const h = harness({ view_hints: [hint('table', 'records')] }, builders({ buildReferenceTables: () => Promise.reject(failed) }));
  expect(await refresh(h)).toMatchObject({ failed: 1, handled: 0 });
  await handlerOf(views.rebuildStage)(h.ctx, { stage: 'reference', offset: 0, again: false, startedAt: 1 });
  const logged = error.mock.calls;
  error.mockRestore();
  expect(logged.map(([message]) => message)).toEqual([
    'views: could not rebuild reference tables; its changes stay pending',
    'views: the full rebuild could not build reference tables; left pending for the refresh',
  ]);
  for (const call of logged) expect(call[1]).toBe(failed);
});

describe('full rebuild', () => {
  it('prunes the histories of names gone from the directory', async () => {
    const h = harness(
      { athlete_summary: ['ann lee', 'bo kim', 'gone athlete'].map((nameKey) => ({ nameKey })) },
      builders({ textViewAnyAge: () => 'Ann Lee\nBo Kim', buildHistories: () => 0 }),
    );
    expect(await handlerOf(views.rebuildStage)(h.ctx, { stage: 'prune', offset: 0, again: false, startedAt: 5 })).toBe('prune -> nat@0');
    expect(h.called('buildHistories')).toEqual([{ keys: ['gone athlete'] }]);
    expect(h.scheduled.map((s) => s.args.stage)).toEqual(['nat']);
  });

  it('sweeps only hints last written before the rebuild began', async () => {
    const h = harness({
      view_hints: [
        { kind: 'meet', key: 'old', seq: 0, updatedAt: 500 },
        { kind: 'meet', key: 'new', seq: 0, updatedAt: 1500 },
        { kind: 'meet', key: 'legacy', seq: 0 },
      ],
    });
    expect(await handlerOf(views.deleteHintsUpdatedBefore)(h.ctx, { before: 1000 })).toBe(1);
    expect(h.hints()).toEqual(['meet:legacy', 'meet:new']);
  });

  it('leaves a hint for a ranking class it could not build and carries on', async () => {
    const h = harness({}, builders({ buildNat: ({ ageCategory }) => { if (ageCategory === 'Open') throw new Error('boom'); return 1; } }));
    await writeView(h.ctx as never, 'rebuild|classes', jsonChunks([nat('Open'), nat('Youth')]), []);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await handlerOf(views.rebuildStage)(h.ctx, { stage: 'nat', offset: 0, again: false, startedAt: 5 });
    error.mockRestore();
    expect(h.called('buildNat')).toHaveLength(2);
    expect(h.hints()).toEqual([`nat:${nat('Open')}`]);
    expect(h.scheduled).toEqual([{ name: 'views:rebuildStage', args: expect.objectContaining({ stage: 'meets', offset: 0, startedAt: 5 }) }]);
    expect(itemAt(h.fake.rows('view_state'), 0).rebuildPosition).toEqual({ stage: 'nat', offset: 0, startedAt: 5, again: false });
  });

  it('resumes a stopped rebuild where its last stage began, not from the scan', async () => {
    const h = harness({
      view_state: [{
        name: 'refresh',
        scheduled: false,
        baseline: [],
        rebuilding: true,
        rebuildHeartbeat: 1,
        rebuildPosition: { stage: 'meets', offset: 40, startedAt: 5, again: false },
      }],
    });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await refresh(h)).toEqual({ restarted: 1 });
    error.mockRestore();
    expect(h.scheduled.find((s) => s.name === 'views:rebuildStage')?.args).toEqual({ stage: 'meets', offset: 40, startedAt: 5, again: true });
    expect(itemAt(h.fake.rows('view_state'), 0).rebuildRestarts).toBe(1);
  });

  describe('asked for while another one is running', () => {
    const MAX_JOBS = 100;
    const runningPastTheMeets = () => ({ name: 'refresh', scheduled: false, baseline: [], rebuilding: true, rebuildHeartbeat: Date.now() });

    async function runScheduledJobs(h: ReturnType<typeof harness>) {
      const ran: { name: string; args: Record<string, unknown> }[] = [];
      for (let job = h.scheduled.shift(); job !== undefined; job = h.scheduled.shift()) {
        ran.push(job);
        if (ran.length > MAX_JOBS) throw new Error(`jobs were still scheduled after ${MAX_JOBS}`);
        await handlerOf<Record<string, unknown>>((views as Record<string, unknown>)[job.name.replace(/^views:/, '')])(h.ctx, job.args);
      }
      return ran;
    }
    const rebuildsStarted = (ran: Awaited<ReturnType<typeof runScheduledJobs>>) => ran.filter(({ name, args }) => name === 'views:rebuildStage' && args.stage === 'scan').length;

    it('starts when that one ends, so results rekeyed after it passed their meets still reach the timelines', async () => {
      const log = jest.spyOn(console, 'log').mockImplementation(() => {});
      const date = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
      const h = harness({
        meets: [JUNE_OPEN],
        athletes: [entrant('Ada', 'June Open')],
        lifting_results: [{ ...result('Ada', date, 100), nameKey: 'an old key' }],
      });
      await runHandler(rebuildMeet(h.ctx as never, 'June Open'));
      await h.fake.db.insert('view_state', runningPastTheMeets());
      await handlerOf(backfillNameKeys)(h.ctx, {});
      expect(h.scheduled.map((s) => s.name)).toEqual(['views:rebuildAll']);
      h.scheduled.push({ name: 'views:rebuildStage', args: { stage: 'sweep', offset: 0, again: false, startedAt: 1 } });
      expect(rebuildsStarted(await runScheduledJobs(h))).toBe(1);
      log.mockRestore();
      expect(JSON.parse((await readViewJsonAnyAge(h.ctx as never, meetKey('June Open', 'timelines'))) ?? '[]')).toEqual([['names', ['Ada']], ['ada', [[date, 40, 60, 100]]]]);
    });

    it('starts once however many times it was asked for, and does not ask for another', async () => {
      const h = harness({ view_state: [runningPastTheMeets()] });
      for (let request = 0; request < 5; request += 1) {
        expect(await handlerOf(views.rebuildAll)(h.ctx, {})).toContain('already running');
      }
      expect(h.scheduled).toEqual([]);
      await handlerOf(views.rebuildStage)(h.ctx, { stage: 'sweep', offset: 0, again: false, startedAt: 1 });
      expect(h.scheduled.filter((s) => s.name === 'views:rebuildAll')).toHaveLength(1);
      expect(itemAt(h.fake.rows('view_state'), 0).rebuildRequested).toBeUndefined();
      expect(rebuildsStarted(await runScheduledJobs(h))).toBe(1);
      expect(itemAt(h.fake.rows('view_state'), 0)).toMatchObject({ rebuilding: false });
      expect(itemAt(h.fake.rows('view_state'), 0).rebuildRequested).toBeUndefined();
    });

    it.each([
      {
        what: 'the one asked for during another rebuild',
        request: async (h: ReturnType<typeof harness>) => {
          await handlerOf(views.requestAnotherRebuild)(h.ctx, {});
          await handlerOf(views.setRebuilding)(h.ctx, { rebuilding: false });
        },
        rebuilding: true,
      },
      { what: 'the one backfillNameKeys schedules', request: (h: ReturnType<typeof harness>) => handlerOf(backfillNameKeys)(h.ctx, {}), rebuilding: false },
    ])('is tried again when beginning it fails: $what', async ({ request, rebuilding }) => {
      const log = jest.spyOn(console, 'log').mockImplementation(() => {});
      const stubs: Record<string, Stub> = {
        beginRefresh: () => {
          throw new Error('view_state changed while this mutation was being run');
        },
      };
      const h = harness({ view_state: [{ ...runningPastTheMeets(), rebuilding }] }, stubs);
      await request(h);
      log.mockRestore();
      expect(h.scheduled).toEqual([{ name: 'views:rebuildAll', args: {} }]);
      h.scheduled.length = 0;
      await expect(handlerOf(views.rebuildAll)(h.ctx, {})).rejects.toThrow('view_state changed');
      expect(h.scheduled).toEqual([{ name: 'views:rebuildAll', args: {} }]);
      delete stubs.beginRefresh;
      expect(rebuildsStarted(await runScheduledJobs(h))).toBe(1);
    });

    it('is answered by any rebuild that starts from the beginning, but not by one that resumes', async () => {
      const position = { stage: 'meets', offset: 40, startedAt: 5, again: false };
      const stateAfterRefresh = async (rebuildPosition?: typeof position) => {
        const h = harness({ view_state: [{ ...runningPastTheMeets(), rebuildHeartbeat: 1, rebuildRequested: true, ...(rebuildPosition ? { rebuildPosition } : {}) }] });
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(await refresh(h)).toEqual({ restarted: 1 });
        error.mockRestore();
        return itemAt(h.fake.rows('view_state'), 0).rebuildRequested;
      };
      expect(await stateAfterRefresh()).toBeUndefined();
      expect(await stateAfterRefresh(position)).toBe(true);
    });

    it('starts at once when that one ended before the request was stored', async () => {
      const h = harness({ view_state: [{ name: 'refresh', scheduled: false, baseline: [], rebuilding: false }] });
      await handlerOf(views.requestAnotherRebuild)(h.ctx, {});
      expect(h.scheduled).toEqual([{ name: 'views:rebuildAll', args: {} }]);
    });
  });

  it('forgets where an earlier rebuild stopped when one starts from the beginning, so losing its first stage cannot resume there', async () => {
    const h = harness({
      view_state: [{ name: 'refresh', scheduled: false, baseline: [], rebuilding: true, rebuildHeartbeat: 1, rebuildPosition: { stage: 'reference', offset: 0, startedAt: 5, again: false } }],
    });
    expect(await handlerOf(views.rebuildAll)(h.ctx, {})).toBe('scheduled');
    expect(itemAt(h.fake.rows('view_state'), 0).rebuildPosition).toBeUndefined();
    await h.fake.db.patch(itemAt(h.fake.docs('view_state'), 0)._id, { rebuildHeartbeat: 1 });
    h.scheduled.length = 0;
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await refresh(h)).toEqual({ restarted: 1 });
    error.mockRestore();
    expect(h.scheduled.find((s) => s.name === 'views:rebuildStage')?.args).toMatchObject({ stage: 'scan', offset: 0 });
  });

  it('counts the builds a rebuild left pending', async () => {
    const h = harness({ view_state: [{ name: 'refresh', scheduled: false, baseline: [] }] }, builders({ buildNat: () => { throw new Error('boom'); } }));
    await writeView(h.ctx as never, 'rebuild|classes', jsonChunks([nat('Open'), nat('Youth')]), []);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await handlerOf(views.rebuildStage)(h.ctx, { stage: 'nat', offset: 0, again: false, startedAt: 5 });
    error.mockRestore();
    expect(itemAt(h.fake.rows('view_state'), 0).rebuildFailures).toBe(2);
    expect(h.hints()).toEqual(['Open', 'Youth'].map((age) => `nat:${nat(age)}`));
    expect(h.fake.rows('view_hints')).toMatchObject([{ retry: true }, { retry: true }]);
  });

  it('sweeps large orphans a few at a time, within a transaction’s read limit', async () => {
    const orphans = Array.from({ length: 7 }, (_, i) => ({ key: natKey('USAW', `Gone ${i}`), etag: 'e', chunk_count: 5, built_at: 10, sources: STAMP }));
    const h = harness({ views: orphans });
    const first = (await handlerOf(views.sweepViewsPage)(h.ctx, { after: '', before: 100 })) as { after: string | null; deleted: number };
    expect(first).toEqual({ after: natKey('USAW', 'Gone 0'), deleted: 1 });
    await handlerOf(views.rebuildStage)(h.ctx, { stage: 'sweep', offset: 0, again: false, startedAt: 100 });
    expect(h.fake.rows('views')).toEqual([]);
  });

  it('sweeps views it did not rebuild unless a later write names them', async () => {
    const header = (key: string, built_at: number) => ({ key, etag: 'e', chunk_count: 1, built_at, sources: STAMP });
    const h = harness({
      views: [
        header(meetKey('Deleted Meet', 'schedule'), 10),
        header(natKey('USAW', 'Deleted class'), 10),
        header('adaptive|men|2025', 10),
        header(natKey('USAW', 'Rebuilt'), 500),
        header(meetKey('Written Meanwhile', 'schedule'), 10),
        header(natKey('USAW', 'Failed'), 10),
        header('search|names', 10),
        header(MEET_INDEX_VIEW, 10),
        header('rebuild|classes', 10),
      ],
      view_chunks: [{ key: meetKey('Deleted Meet', 'schedule'), index: 0, text: '[]' }],
      view_hints: [
        { kind: 'meet', key: 'Written Meanwhile', seq: 0, updatedAt: 200 },
        { kind: 'nat', key: JSON.stringify(['USAW', 'Failed']), seq: 0, updatedAt: 300 },
        { kind: 'meet', key: 'Deleted Meet', seq: 0, updatedAt: 50 },
      ],
    });
    await handlerOf(views.rebuildStage)(h.ctx, { stage: 'sweep', offset: 0, again: false, startedAt: 100 });
    expect(h.fake.rows('views').map((v) => v.key).sort()).toEqual(
      [natKey('USAW', 'Failed'), natKey('USAW', 'Rebuilt'), MEET_INDEX_VIEW, meetKey('Written Meanwhile', 'schedule'), 'rebuild|classes', 'search|names'].sort(),
    );
    expect(h.fake.rows('view_chunks')).toEqual([]);
    expect(h.hints()).toEqual([`meet:Written Meanwhile`, `nat:${JSON.stringify(['USAW', 'Failed'])}`]);
    expect(itemAt(h.fake.rows('view_state'), 0).rebuilding).toBe(false);
  });
});

describe('search suggestions for a caller that asks for one hidden federation', () => {
  const LIFTERS = [
    ['Ann Lee', 'USAW'],
    ['Ann Leeds', 'BWL'],
    ['Ann Leeming', 'WCH'],
  ] as const;
  const RESULTS = {
    lifting_results: LIFTERS.map(([name, federation]) => ({ name, nameKey: normalizeName(name), date: '2026-01-01', meet: 'Open', eventId: federation, adaptive: false, federation })),
  };

  it('suggest the names of the federation asked for and leave the other hidden one out', async () => {
    const h = harness(RESULTS, builders());
    await writeView(h.ctx as never, RESULT_NAMES_VIEW, textChunks(LIFTERS.map(([name]) => name).join('\n')), [], { text: true });
    const suggestions = async (includeFederations?: string[]) => ((await handlerOf(search)(h.ctx, { query: 'Ann Le', includeFederations })) as { suggestions: string[] }).suggestions;
    expect(await suggestions()).toEqual(['Ann Lee']);
    expect(await suggestions(['BWL'])).toEqual(['Ann Lee', 'Ann Leeds']);
    expect(await suggestions(['WCH'])).toEqual(['Ann Lee', 'Ann Leeming']);
  });

  it('checks bests with the same cleaned name list as the API, including empty and padded roster entries', async () => {
    const h = harness(RESULTS, builders());
    const bests = (names: string[]) => handlerOf(live)(h.ctx, { endpoint: 'bests', args: { names, cutoffDate: '2025-01-01' } });
    const expected = await bests(['Ann Lee']);
    expect(expected).toContain('"name":"Ann Lee"');
    expect(await bests([' Ann Lee ', '   ', 'Ann Lee'])).toEqual(expected);
  });

  it('answers from only the rarest bigram when neither the first shard nor the full directory is available', async () => {
    const h = harness(RESULTS, builders());
    const sizes = [['an', 100], ['nn', 43], ['n ', 29], [' l', 3], ['le', 54]];
    await writeView(h.ctx as never, SEARCH_SHARD_SIZES_VIEW, jsonChunks(sizes), []);
    await writeView(h.ctx as never, searchShardKey(' l'), textChunks('Ann Lee\nAnn Leeds\nAnn Leeming'), [], { text: true });
    expect(await handlerOf(search)(h.ctx, { query: 'Ann Le' })).toMatchObject({ suggestions: ['Ann Lee'] });
    expect(await handlerOf(search)(h.ctx, { query: 'Ann Le', includeFederations: ['WCH'] })).toMatchObject({
      suggestions: ['Ann Lee', 'Ann Leeming'],
    });
  });

  it('checks search shards against the full directory with the same federation selection', async () => {
    const h = harness(RESULTS, builders());
    await writeView(h.ctx as never, RESULT_NAMES_VIEW, textChunks(LIFTERS.map(([name]) => name).join('\n')), [], { text: true });
    const full = async (includeFederations?: string[]) =>
      handlerOf(live)(h.ctx, { endpoint: 'searchSuggestions', args: { query: 'An', includeFederations } });
    const answer = (suggestions: string[]) => JSON.stringify({ matched_name: null, suggestions, results: [], truncated: false, choice: null });
    expect(await full()).toBe(answer(['Ann Lee']));
    expect(await full(['WCH'])).toBe(answer(['Ann Lee', 'Ann Leeming']));
    expect(await full(['WCH', 'BWL'])).toBe(answer(['Ann Lee', 'Ann Leeds', 'Ann Leeming']));
    await writeView(h.ctx as never, searchShardKey('an'), textChunks('Ann Leeds'), [], { text: true });
    await writeView(h.ctx as never, SEARCH_SHARD_SIZES_VIEW, jsonChunks([['an', 1]]), []);
    expect(await handlerOf(search)(h.ctx, { query: 'An' })).toMatchObject({ suggestions: [] });
    expect(await full()).toBe(answer(['Ann Lee']));
  });
});

describe('search shards after a change to the fold (#348)', () => {
  const NAMES = ["Brandyn O'Neal", 'Colin O\u2019Neal', 'Nick  Eudy'];
  const RESULTS = { lifting_results: NAMES.map((name) => ({ name, nameKey: normalizeName(name), date: '2026-01-01', meet: 'Open', eventId: '1', adaptive: false, federation: 'USAW' })) };

  async function oldShards(h: ReturnType<typeof harness>) {
    const ctx = h.ctx as never;
    await writeView(ctx, RESULT_NAMES_VIEW, textChunks(NAMES.join('\n')), [], { text: true });
    await writeView(ctx, searchShardKey("o'"), textChunks("Brandyn O'Neal"), [], { text: true });
    await writeView(ctx, searchShardKey("'n"), textChunks("Brandyn O'Neal"), [], { text: true });
  }

  it('reads the whole directory, not old shards, until the new size table is built', async () => {
    const h = harness(RESULTS, builders());
    await oldShards(h);
    const answer = (await handlerOf(search)(h.ctx, { query: "O'Neal" })) as { suggestions: string[] };
    expect(answer.suggestions).toEqual(["Brandyn O'Neal", 'Colin O\u2019Neal']);
  });

  it('never starts a size table from a patch, and the hourly job builds the shards', async () => {
    const h = harness(RESULTS, builders());
    await oldShards(h);
    await handlerOf(views.patchSearchShards)(h.ctx, { bigrams: ['ni'], added: ['Nick  Eudy'], removed: [] });
    expect(await readViewJsonAnyAge(h.ctx as never, SEARCH_SHARD_SIZES_VIEW)).toBeNull();

    expect(await handlerOf(views.refreshJob)(h.ctx, {})).toMatchObject({ searchShards: 3 });
    expect(await readViewJsonAnyAge(h.ctx as never, SEARCH_SHARD_SIZES_VIEW)).not.toBeNull();
    expect(await readViewTextAnyAge(h.ctx as never, searchShardKey("o'"))).toBe("Brandyn O'Neal\nColin O\u2019Neal");
    const answer = (await handlerOf(search)(h.ctx, { query: 'Colin O\u2019Neal' })) as { suggestions: string[] };
    expect(answer.suggestions).toEqual(['Colin O\u2019Neal']);
  });
});

const MINUTE = 60_000;
const outOfTimeAfter = (name: string, answer: Stub) => {
  let skipped = 0;
  const real = Date.now.bind(Date);
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => real() + skipped);
  const stub: Stub = (args) => { skipped += 4 * MINUTE; return answer(args); };
  return { stubs: { [name]: stub }, restore: () => clock.mockRestore() };
};
const stage = (h: ReturnType<typeof harness>, args: Record<string, unknown>) => handlerOf<Record<string, unknown>>(views.rebuildStage)(h.ctx, { offset: 0, again: false, startedAt: 5, ...args });

describe('each step a refresh and a rebuild rely on', () => {
  it('releases the lease when a refresh meets an answer it cannot read', async () => {
    const h = harness({}, builders({ pendingHints: () => null }));
    await expect(refresh(h)).rejects.toThrow(TypeError);
    expect(h.called('releaseRefresh')).toHaveLength(1);
    expect(itemAt(h.fake.rows('view_state'), 0).refreshLease).toBeUndefined();
  });

  it('waits half a minute before it tries again to begin', async () => {
    const h = harness({}, builders({ beginRefresh: () => Promise.reject(new Error('conflict')) }));
    await expect(refresh(h)).rejects.toThrow('conflict');
    expect(h.ctx.scheduler.runAfter.mock.calls.map(([delay]) => delay)).toEqual([views.REFRESH_BUSY_RETRY_MS]);
  });

  it('queues itself again while a full rebuild runs', async () => {
    const h = harness({ view_hints: [hint('table', 'records')], view_state: [{ name: 'refresh', scheduled: true, baseline: [], rebuilding: true, rebuildHeartbeat: Date.now() }] }, builders());
    expect(await refresh(h)).toEqual({ waiting: 1 });
    expect(h.scheduled.map((s) => s.name)).toEqual(['views:refresh']);
    expect(h.hints()).toEqual(['table:records']);
  });

  it('keeps a meet hint whose name could not be indexed', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness({ meets: [{ name: 'Known Meet' }], view_hints: [hint('meet', 'Known Meet')] }, builders({ 'meetNames:buildMeetNames': () => Promise.reject(new Error('too many reads')) }));
    expect(await refresh(h)).toMatchObject({ failed: 1, handled: 0 });
    error.mockRestore();
    expect(h.hints()).toEqual(['meet:Known Meet']);
  });

  it('puts a new name in the search shards and clears the pending change', async () => {
    const h = harness({ lifting_results: [{ ...result('Ada', '2026-01-01', 100) }], view_hints: [hint('name', 'Ada')] }, builders());
    expect(await refresh(h)).toMatchObject({ handled: 1, failed: 0 });
    expect(await readViewTextAnyAge(h.ctx as never, searchShardKey('ad'))).toBe('Ada');
    expect(h.fake.rows('search_shard_pending')).toEqual([]);
  });

  it('fails the hourly job with the plain error name its alert shows', async () => {
    const h = harness({}, builders({ jsonViewAnyAge: () => '[]', refreshHealth: () => ({ oldestHintAt: null, rebuildRestarts: 2, rebuildFailures: 0 }) }));
    const failure: unknown = await handlerOf(views.refreshJob)(h.ctx, {}).catch((error: unknown) => error);
    expect(String(failure)).toMatch(/^Error: views are behind: the full rebuild has stopped and been restarted 2 times/);
  });

  it('fails a rebuild stage that can neither build a group nor leave its hint', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness({}, builders({ buildReferenceTables: () => Promise.reject(new Error('a')), requeueHints: () => Promise.reject(new Error('b')) }));
    await expect(stage(h, { stage: 'reference' })).rejects.toThrow('b');
    error.mockRestore();
    expect(h.scheduled).toEqual([]);
  });

  it('runs every stage of a full rebuild, storing what each one owes the next', async () => {
    const pages = [{ meets: ['June Open'], after: 'June Open' }, { meets: ['Roster Meet'], after: null }];
    let page = 0;
    const row = { ...result('Ada', '2026-01-01', 100), age: 'Open' };
    const h = harness({ meets: [JUNE_OPEN], lifting_results: [row] }, builders({ distinctMeetsPage: ({ table }) => table === 'athletes' && page < 2 ? pages[page++] : { meets: [], after: null } }));
    await writeView(h.ctx as never, searchShardKey('zz'), textChunks('Gone'), [], { text: true });
    const ran: string[] = [];
    await handlerOf(views.rebuildAll)(h.ctx, {});
    for (const { name, args } of h.scheduled) if (name === 'views:rebuildStage') ran.push(await handlerOf<Record<string, unknown>, string>(views.rebuildStage)(h.ctx, args));
    expect(ran).toEqual(['scan -> histories@0', 'histories -> prune@0', 'prune -> nat@0', 'nat -> meets@0', 'meets -> reference@0', 'reference -> sweep@0', 'done']);
    expect(h.scheduled[h.scheduled.length - 1]?.name).toBe('views:refresh');
    expect(await readViewTextAnyAge(h.ctx as never, searchShardKey('ad'))).toBe('Ada');
    expect(h.called('deleteSearchShards')).toEqual([{ keys: [searchShardKey('zz')] }]);
    expect(h.fake.rows('data_versions')).toContainEqual({ table: 'athlete_history_ready', version: 1 });
    expect(JSON.parse((await readViewJsonAnyAge(h.ctx as never, MEET_INDEX_VIEW)) ?? 'null')).toEqual(['June Open', 'Roster Meet']);
    expect(h.called('buildNat')).toEqual([{ federation: 'USAW', ageCategory: 'Open' }]);
  });

  it('resumes a scan that ran out of time from its cursor, with the names and classes it had read', async () => {
    const pages = [{ names: ['Ada'], classes: [nat('Open')], cursor: 'second', isDone: false }, { names: ['Bo'], classes: [nat('Youth')], cursor: 'end', isDone: true }];
    const { stubs, restore } = outOfTimeAfter('scanResultsPage', ({ cursor }) => pages[cursor === 'second' ? 1 : 0]);
    const h = harness({}, builders(stubs));
    expect(await stage(h, { stage: 'scan' })).toBe('scan -> scan@0');
    const next = itemAt(h.scheduled, 0).args;
    expect(next).toMatchObject({ stage: 'scan', cursor: 'second', startedAt: 5 });
    await handlerOf<Record<string, unknown>>(views.rebuildStage)(h.ctx, next);
    restore();
    expect(await readViewTextAnyAge(h.ctx as never, RESULT_NAMES_VIEW)).toBe('Ada\nBo');
    expect(JSON.parse((await readViewJsonAnyAge(h.ctx as never, 'rebuild|classes')) ?? 'null')).toEqual([nat('Open'), nat('Youth')]);
  });

  it.each([
    ['prune', 'summaryKeysAfter', () => Array.from({ length: 4000 }, (_, i) => `k${i}`), 'k3999'],
    ['sweep', 'sweepViewsPage', () => ({ after: 'nat|b', deleted: 0 }), 'nat|b'],
  ])('resumes a %s that ran out of time after the last key it read', async (name, call, answer, after) => {
    const { stubs, restore } = outOfTimeAfter(call, answer);
    const h = harness({}, builders({ ...stubs, buildHistories: () => 0 }));
    await stage(h, { stage: name });
    restore();
    expect(h.scheduled.map((s) => s.args)).toEqual([expect.objectContaining({ stage: name, after })]);
  });

  it('sweeps every full batch of old hints', async () => {
    const answers = [1000, 1000, 3];
    const h = harness({}, builders({ deleteHintsUpdatedBefore: () => answers.shift() }));
    await stage(h, { stage: 'sweep' });
    expect(h.called('deleteHintsUpdatedBefore')).toHaveLength(3);
  });

  it('stores the search shards a megabyte and a half at a time, losing none', async () => {
    const names = Array.from({ length: 9000 }, (_, i) => `${'ab cd ef '.repeat(8)}${i}`);
    const stored: string[] = [];
    const h = harness({}, builders({ textViewAnyAge: () => names.join('\n'), storeSearchShards: ({ shards }) => { stored.push(...(shards as { bigram: string }[]).map(({ bigram }) => bigram)); }, storeSearchShardSizes: () => null }));
    await handlerOf(views.buildSearchShards)(h.ctx, {});
    expect(h.called('storeSearchShards').length).toBeGreaterThan(1);
    const [{ sizes }] = h.called('storeSearchShardSizes') as [{ sizes: { bigram: string }[] }];
    expect(stored).toEqual(sizes.map(({ bigram }) => bigram));
  });

  it('hands the stats build every previous best it asked for, read 200 at a time', async () => {
    const meet = 'June Open';
    const names = Array.from({ length: 201 }, (_, i) => `Lifter ${i}`);
    const overrides = builders();
    delete overrides.statsBuildPlan;
    delete overrides.buildMeetStats;
    const h = harness({
      athletes: names.map((name) => entrant(name, meet)),
      lifting_results: names.flatMap((name) => [result(name, '2026-06-20', 150, { meet }), result(name, '2025-06-21', 100)]),
    }, overrides);
    await runHandler(rebuildMeet(h.ctx as never, meet));
    expect(h.called('statsPreviousBests').map((args) => (args.wanted as unknown[]).length)).toEqual([200, 1]);
    const view = await storedStats(h, meet);
    expect(view.rows.map((entry) => entry.previous_best)).toEqual(names.map(() => 100));
  });
});

describe('large roster timeline views', () => {
  const meet = 'Full Open';
  const names = (size: number) => Array.from({ length: size }, (_, i) => `Lifter ${i}`);

  it('assembles the whole roster across bounded queries, folding duplicate spellings once', async () => {
    const people = names(INDEX_RANGES_ONE_QUERY_MAY_READ + 1);
    const all = [...people, ' LIFTER   1 '];
    const date = new Date().toISOString().slice(0, 10);
    const h = harness({
      athletes: all.map((name) => entrant(name, meet)),
      lifting_results: [result('Lifter 1', date, 180)],
    });
    await runHandler(views.buildTimelines(h.ctx as never, meet));
    const calls = h.called('timelineBatch');
    expect(calls).toHaveLength(Math.ceil(people.length / TIMELINE_READ_BATCH));
    expect(calls.every(({ names }) => Array.isArray(names) && names.length <= TIMELINE_READ_BATCH)).toBe(true);
    const text = await readViewJsonAnyAge(h.ctx as never, meetKey(meet, 'timelines'));
    const items: unknown = JSON.parse(text ?? 'null');
    if (!Array.isArray(items)) throw new Error('Missing timeline view');
    const view = readTimelinesView(items);
    expect(view.names).toHaveLength(all.length);
    expect(view.timelines).toHaveLength(people.length);
    expect(new Map(view.timelines).get('lifter 1')).toEqual([[date, 80, 100, 180]]);
  });

  it.each([
    ['keeps the old view when an entrant joins this roster', meet, false],
    ['publishes through a write to another roster', 'Another Open', true],
  ])('%s in between timeline pages', async (_what, changedMeet, publishes) => {
    const overrides: Record<string, Stub> = {};
    const h = harness({ athletes: names(INLINE_TIMELINES + 1).map((name) => entrant(name, meet)) }, overrides);
    const key = meetKey(meet, 'timelines');
    await writeView(h.ctx as never, key, jsonChunks(['previous']), STAMP);
    overrides.timelineBatch = async (args) => {
      if (h.called('timelineBatch').length === 2) {
        await h.fake.db.insert('athletes', entrant('Late Entry', changedMeet));
        await h.fake.db.insert('data_versions', { table: 'athletes', version: 2 });
      }
      return handlerOf(views.timelineBatch)(h.ctx, args);
    };
    const build = runHandler(views.buildTimelines(h.ctx as never, meet));
    if (publishes) await expect(build).resolves.toBeUndefined();
    else await expect(build).rejects.toThrow(/changed while building/);
    const stored = await readViewJsonAnyAge(h.ctx as never, key);
    expect(stored === '["previous"]').toBe(!publishes);
  });
});

async function storedStats(h: ReturnType<typeof harness>, meet: string) {
  const text = await readViewJsonAnyAge(h.ctx as never, meetKey(meet, 'stats'));
  const items: unknown = JSON.parse(text ?? 'null');
  const stats = Array.isArray(items) ? currentStats(items) : null;
  if (!stats) throw new Error('Missing meet statistics');
  return stats;
}

describe('membership reads for meet statistics', () => {
  const meet = 'Nationals';
  const date = '2026-06-01';
  const size = 2050;
  const entries = Array.from({ length: size }, (_, i) => ({
    name: i < 2 ? 'Same Name' : `Person ${i}`, memberId: String(100000 + i), lifter: `athlete:${i}`, club: `Club ${i}`,
  }));
  const field = {
    athletes: entries.map(({ name, memberId, club }) => ({ ...entrant(name, meet), memberId, club })),
    lifting_results: entries.map(({ name, lifter }, i) => result(name, date, i === 1 ? 190 : 180, { meet, lifterId: lifter, age: "Open Women's 64kg" })),
    lifter_memberships: entries.map(({ memberId, lifter }) => ({ membership: memberId, athleteId: lifter })),
    lifter_names: entries.map(({ name, lifter }) => ({ nameKey: normalizeName(name), athleteId: lifter })),
  };

  it('looks up only the relevant named-class competitors live and builds the full field in bounded reads', async () => {
    const h = harness(field);
    const reads = jest.spyOn(h.ctx.db, 'query');
    const live = await computeStats(h.ctx as never, meet, ({ club }) => club === 'Club 1');
    expect(live.rows.map(({ total }) => total)).toEqual([190]);
    expect(reads.mock.calls.filter(([table]) => table === 'lifter_memberships')).toHaveLength(2);
    await expect(computeStats(h.ctx as never, meet)).rejects.toThrow(/refreshed meet statistics/);
    reads.mockClear();
    await runHandler(views.buildStats(h.ctx as never, meet));
    expect(reads.mock.calls.filter(([table]) => table === 'lifter_memberships')).toHaveLength(size);
    reads.mockRestore();
    const sizes = h.called('statsMembers').map(({ entries }) => Array.isArray(entries) ? entries.length : 0);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(size);
    expect(Math.max(...sizes) * 2).toBeLessThan(INDEX_RANGES_ONE_QUERY_MAY_READ);
    const { rows } = await storedStats(h, meet);
    expect(rows).toHaveLength(size);
    expect(rows.filter(({ club }) => club === 'Club 1')).toEqual(live.rows);
    expect(rows.find(({ club }) => club === 'Club 0')?.total).toBe(180);
  });

  it('leaves existing stats intact after a roster change between membership and previous best reads', async () => {
    const overrides: Record<string, Stub> = {};
    const h = harness({ athletes: field.athletes.slice(0, 2), lifting_results: field.lifting_results.slice(0, 2) }, overrides);
    const key = meetKey(meet, 'stats');
    await writeView(h.ctx as never, key, jsonChunks(['previous']), STAMP);
    overrides.statsMembers = async () => {
      await h.fake.db.insert('athletes', entrant('Late Entry', meet));
      return [];
    };
    await expect(runHandler(views.buildStats(h.ctx as never, meet))).rejects.toThrow(/changed while building/);
    expect(await readViewJsonAnyAge(h.ctx as never, key)).toBe('["previous"]');
  });
});
