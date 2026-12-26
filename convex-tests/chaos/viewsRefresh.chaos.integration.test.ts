import * as fc from 'fast-check';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { internal } from '../../convex/_generated/api';
import { REBUILD_STALE_MS, STAGE_BUDGET_MS } from '../../convex/views/shared';
import { freshViewProblems, historyMismatches, settledViewProblems, storedViews, viewOracle } from './viewOracle';
import {
  advanceClock,
  advanceClockThroughJobs,
  advanceClockToFirstJobIfNoneDue,
  chaosBackend,
  dueJobs,
  errorText,
  injectedFailure,
  INJECTED_FAILURE,
  installChaosClock,
  interruptBeforeSteps,
  nextJobAt,
  pendingJobs,
  runJobsByHand,
  runSomeDueJobs,
  withActionSteps,
  type ChaosBackend,
  type JobOutcome,
} from './world';

beforeAll(() => {
  vi.stubEnv('ENABLE_CRONS', 'true');
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const START = Date.parse('2026-06-20T01:00:00Z');
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const LATEST_CLOCK = START + 19 * HOUR;
const REFRESH_LEASE_EXPIRY_MS = 11 * MINUTE + SECOND;
const MAX_SETTLE_ROUNDS = 120;
const SETTLE_STEP_MS = MINUTE;
const VIEWS_BEHIND = 'views are behind';

const clock = installChaosClock(START);

type MeetRow = { name: string; sourceId: string; startDate: string; endDate: string; timeZone: string; status: 'upcoming' | 'ongoing' | 'completed'; federation: string };

const MEET_ROWS: readonly MeetRow[] = [
  { name: 'Fall Open', sourceId: '101', startDate: '2025-11-08', endDate: '2025-11-08', timeZone: 'America/Chicago', status: 'completed', federation: 'USAW' },
  { name: 'Spring Open', sourceId: '102', startDate: '2026-05-02', endDate: '2026-05-03', timeZone: 'America/New_York', status: 'completed', federation: 'USAW' },
  { name: 'Summer Classic', sourceId: '103', startDate: '2026-06-20', endDate: '2026-06-21', timeZone: 'America/Los_Angeles', status: 'upcoming', federation: 'USAW' },
];

const LINKED_TITLE = 'Spring Open Finals';

type ResultMeet = { meet: string; eventId: string; date: string; federation: string };

const RESULT_MEETS: readonly ResultMeet[] = [
  { meet: 'Fall Open', eventId: 'e-fall', date: '2025-11-08', federation: 'USAW' },
  { meet: 'Spring Open', eventId: 'e-spring', date: '2026-05-03', federation: 'USAW' },
  { meet: LINKED_TITLE, eventId: 'e-finals', date: '2026-05-03', federation: 'USAW' },
  { meet: 'Summer Classic', eventId: 'e-summer', date: '2026-06-21', federation: 'USAW' },
  { meet: 'Winter Cup', eventId: 'e-winter', date: '2026-01-10', federation: 'USAMW' },
];

const ROSTER_MEETS = ['Fall Open', 'Spring Open', 'Summer Classic'] as const;

const ATHLETES = ['Ann Lee', 'ann  lee', 'Bo Diaz', "Cy O'Neal", 'Cy O’Neal', 'Dee Park'] as const;
const GENDERS = ['Women', 'Women', 'Men', 'Men', 'Men', 'Women'] as const;
const AGE_CATEGORIES = ['Open', 'Masters (35-39)'] as const;
const CLUBS = ['Rose City', 'ROSECITY.', 'Iron Barn'] as const;

const meetIndex = fc.nat({ max: RESULT_MEETS.length - 1 });
const athleteIndex = fc.nat({ max: ATHLETES.length - 1 });

const upsertResult = fc.record({
  kind: fc.constant('upsertResult' as const),
  athlete: athleteIndex,
  meet: meetIndex,
  age: fc.nat({ max: AGE_CATEGORIES.length - 1 }),
  snatch: fc.integer({ min: 40, max: 120 }),
  adaptive: fc.boolean(),
});

const deleteResult = fc.record({ kind: fc.constant('deleteResult' as const), athlete: athleteIndex, meet: meetIndex });

const replaceRoster = fc.record({
  kind: fc.constant('replaceRoster' as const),
  meet: fc.nat({ max: ROSTER_MEETS.length - 1 }),
  entrants: fc.array(fc.boolean(), { minLength: ATHLETES.length, maxLength: ATHLETES.length }),
  sessions: fc.boolean(),
  club: fc.nat({ max: CLUBS.length - 1 }),
});

const setStatus = fc.record({
  kind: fc.constant('setStatus' as const),
  meet: fc.nat({ max: MEET_ROWS.length - 1 }),
  status: fc.constantFrom('upcoming' as const, 'ongoing' as const, 'completed' as const),
});

const deleteMeet = fc.record({ kind: fc.constant('deleteMeet' as const), meet: fc.nat({ max: MEET_ROWS.length - 1 }), dryRun: fc.boolean() });

const writeCommand = fc.oneof(
  { weight: 6, arbitrary: upsertResult },
  { weight: 3, arbitrary: deleteResult },
  { weight: 2, arbitrary: replaceRoster },
  { weight: 1, arbitrary: setStatus },
  { weight: 1, arbitrary: deleteMeet },
);
type WriteCommand = typeof writeCommand extends fc.Arbitrary<infer T> ? T : never;

const INTERRUPTIBLE_STEPS = [
  'cronStatus:finish',
  'cronStatus:markSent',
  'cronStatus:queuedWhileAlerting',
  'cronStatus:raiseAlert',
  'cronStatus:start',
  'ingest:updateMeetStatuses',
  'meetNames:buildMeetNames',
  'meetNames:meetsWithRows',
  'meetNames:patchMeetNames',
  'meetNames:storeMeetNames',
  'views:beginRefresh',
  'views:buildClubs',
  'views:buildHistories',
  'views:buildMeet',
  'views:buildMeetStats',
  'views:buildMeetTimelines',
  'views:buildNat',
  'views:buildReferenceTables',
  'views:buildSearchShards',
  'views:buildWso',
  'views:clearPendingShardChanges',
  'views:clearRebuildFailures',
  'views:clubsPage',
  'views:deleteHints',
  'views:deleteHintsUpdatedBefore',
  'views:deleteMeetViews',
  'views:deleteSearchShards',
  'views:distinctMeetsPage',
  'views:jsonViewAnyAge',
  'views:markHistoriesReady',
  'views:meetRowNamesPage',
  'views:meetsListingAny',
  'views:meetsWithViews',
  'views:natPage',
  'views:patchMeetIndex',
  'views:patchSearchShards',
  'views:pendingHints',
  'views:pendingShardChanges',
  'views:queueRefresh',
  'views:refreshHealth',
  'views:releaseRefresh',
  'views:requestAnotherRebuild',
  'views:requeueHints',
  'views:scanResultsPage',
  'views:setRebuilding',
  'views:statsBuildPlan',
  'views:statsMembers',
  'views:statsPreviousBests',
  'views:storeClubs',
  'views:storeMeetIndex',
  'views:storeNat',
  'views:storeResultNames',
  'views:storeScratchJson',
  'views:storeScratchText',
  'views:storeSearchShardSizes',
  'views:storeSearchShards',
  'views:timelineBatch',
  'views:summaryKeysAfter',
  'views:sweepViewsPage',
  'views:syncResultNames',
  'views:textViewAnyAge',
  'views:viewKeysWithPrefix',
] as const;

const interruption = fc.record({
  before: fc.constantFrom(...INTERRUPTIBLE_STEPS),
  occurrence: fc.nat({ max: 2 }),
  what: fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('write' as const), write: writeCommand }) },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('clock' as const),
        ms: fc.constantFrom(5 * SECOND, STAGE_BUDGET_MS + SECOND, REFRESH_LEASE_EXPIRY_MS, REBUILD_STALE_MS + SECOND),
      }),
    },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('fail' as const) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('concurrentRefresh' as const) }) },
  ),
});
type Interruption = typeof interruption extends fc.Arbitrary<infer T> ? T : never;

const interruptions = fc.array(interruption, { maxLength: 4 });

const command = fc.oneof(
  { weight: 8, arbitrary: writeCommand },
  {
    weight: 5,
    arbitrary: fc.record({ kind: fc.constant('someJobs' as const), picks: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }), interruptions }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('drainDue' as const), interruptions }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('advance' as const),
      ms: fc.oneof(fc.integer({ min: SECOND, max: 10 * MINUTE }), fc.constantFrom(STAGE_BUDGET_MS + SECOND, REBUILD_STALE_MS + SECOND, HOUR)),
      runJobs: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('hourlyRefresh' as const), interruptions }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('meetStatusJob' as const), interruptions }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('rebuildAll' as const), interruptions }) },
);
type Command = typeof command extends fc.Arbitrary<infer T> ? T : never;

const seedWorld = fc.record({
  results: fc.array(upsertResult, { minLength: 2, maxLength: 8 }),
  rosters: fc.array(replaceRoster, { minLength: 1, maxLength: 3 }),
});
type SeedWorld = typeof seedWorld extends fc.Arbitrary<infer T> ? T : never;

const resultRow = (write: Extract<WriteCommand, { kind: 'upsertResult' }>) => {
  const meet = RESULT_MEETS[write.meet]!;
  const cleanAndJerk = write.snatch + 25;
  return {
    eventId: meet.eventId,
    meet: meet.meet,
    date: meet.date,
    name: ATHLETES[write.athlete]!,
    age: AGE_CATEGORIES[write.age]!,
    bodyWeight: 70 + write.athlete,
    snatch1: write.snatch - 5,
    snatch2: write.snatch,
    snatch3: -(write.snatch + 3),
    snatchBest: write.snatch,
    cj1: cleanAndJerk - 5,
    cj2: cleanAndJerk,
    cj3: -(cleanAndJerk + 3),
    cjBest: cleanAndJerk,
    total: write.snatch + cleanAndJerk,
    adaptive: write.adaptive,
    federation: meet.federation,
  };
};

const rosterRows = (write: Extract<WriteCommand, { kind: 'replaceRoster' }>) => {
  const meet = ROSTER_MEETS[write.meet]!;
  return ATHLETES.flatMap((name, index) =>
    write.entrants[index]
      ? [
          {
            memberId: String(100_000 + index),
            name,
            age: 30 + index,
            club: CLUBS[(write.club + index) % CLUBS.length]!,
            wso: 'Pacific',
            gender: GENDERS[index]!,
            weightClass: GENDERS[index] === 'Women' ? '64' : '81',
            entryTotal: 150 + 10 * index,
            meet,
            adaptive: false,
            ...(write.sessions ? { sessionNumber: 1 + (index % 2), sessionPlatform: index % 2 === 0 ? 'Red' : 'Blue' } : {}),
          },
        ]
      : [],
  );
};

const unlessTheMeetIsGone = async (write: Promise<unknown>) => {
  await write.catch((error: unknown) => {
    if (!/no meet named|nothing is stored for a meet named/.test(errorText(error))) throw error;
  });
};

const applyWrite = async (t: ChaosBackend, write: WriteCommand) => {
  switch (write.kind) {
    case 'upsertResult':
      await t.mutation(internal.ingest.upsertLiftingResults, { rows: [resultRow(write)] });
      return;
    case 'deleteResult': {
      const meet = RESULT_MEETS[write.meet]!;
      await t.mutation(internal.ingest.deleteLiftingResults, { keys: [{ eventId: meet.eventId, meet: meet.meet, name: ATHLETES[write.athlete]! }] });
      return;
    }
    case 'replaceRoster':
      await t.mutation(internal.ingest.replaceMeetAthletes, {
        meet: ROSTER_MEETS[write.meet]!,
        rows: rosterRows(write),
        allowEmpty: true,
        allowUnchecked: true,
      });
      return;
    case 'setStatus':
      await unlessTheMeetIsGone(t.mutation(internal.ingest.setMeetStatus, { name: MEET_ROWS[write.meet]!.name, status: write.status }));
      return;
    case 'deleteMeet':
      await unlessTheMeetIsGone(t.mutation(internal.ingest.deleteMeets, { meets: MEET_ROWS[write.meet]!.name, dryRun: write.dryRun }));
      return;
  }
};

const isExpectedFailure = (error: unknown) => {
  const message = errorText(error);
  return message.includes(INJECTED_FAILURE) || message.startsWith(VIEWS_BEHIND);
};

const requireExpectedOutcomes = (outcomes: readonly JobOutcome[]) => {
  for (const outcome of outcomes) {
    if (outcome.error !== undefined && !isExpectedFailure(outcome.error)) throw outcome.error;
  }
};

const runExpectingOnlyInjectedFailures = async (run: () => Promise<unknown>) => {
  await run().catch((error: unknown) => {
    if (!isExpectedFailure(error)) throw error;
  });
};

const interruptedSteps = (t: ChaosBackend, planned: readonly Interruption[]) =>
  interruptBeforeSteps(planned, async (what, step) => {
    switch (what.kind) {
      case 'write':
        await applyWrite(t, what.write);
        return;
      case 'clock':
        advanceClock(Math.min(what.ms, Math.max(0, LATEST_CLOCK - Date.now())));
        return;
      case 'concurrentRefresh':
        await runExpectingOnlyInjectedFailures(() => t.action(internal.views.refresh, {}));
        return;
      case 'fail':
        throw injectedFailure(step);
    }
  });

const runDueJobs = async (t: ChaosBackend) => requireExpectedOutcomes(await runJobsByHand(t, await dueJobs(t)));

const applyCommand = async (t: ChaosBackend, next: Command) => {
  switch (next.kind) {
    case 'upsertResult':
    case 'deleteResult':
    case 'replaceRoster':
    case 'setStatus':
    case 'deleteMeet':
      await applyWrite(t, next);
      return;
    case 'advance': {
      const target = Math.min(Date.now() + next.ms, LATEST_CLOCK);
      if (next.runJobs) await advanceClockThroughJobs(target, () => nextJobAt(t), () => runDueJobs(t));
      else advanceClock(Math.max(0, target - Date.now()));
      return;
    }
    case 'someJobs':
      await advanceClockToFirstJobIfNoneDue(t, LATEST_CLOCK);
      await withActionSteps(interruptedSteps(t, next.interruptions), async () => requireExpectedOutcomes(await runSomeDueJobs(t, next.picks)));
      return;
    case 'drainDue':
      await advanceClockToFirstJobIfNoneDue(t, LATEST_CLOCK);
      await withActionSteps(interruptedSteps(t, next.interruptions), () => runDueJobs(t));
      return;
    case 'hourlyRefresh':
      await withActionSteps(interruptedSteps(t, next.interruptions), () =>
        runExpectingOnlyInjectedFailures(() => t.action(internal.cronJobs.run, { job: 'views-refresh' })),
      );
      return;
    case 'meetStatusJob':
      await withActionSteps(interruptedSteps(t, next.interruptions), () =>
        runExpectingOnlyInjectedFailures(() => t.action(internal.cronJobs.run, { job: 'complete-ended-meets' })),
      );
      return;
    case 'rebuildAll':
      await withActionSteps(interruptedSteps(t, next.interruptions), () => runExpectingOnlyInjectedFailures(() => t.action(internal.views.rebuildAll, {})));
      return;
  }
};

const refreshIsIdle = async (t: ChaosBackend) =>
  await t.run(async (ctx) => {
    const hints = await ctx.db.query('view_hints').take(1);
    const state = await ctx.db
      .query('view_state')
      .withIndex('by_name', (q) => q.eq('name', 'refresh'))
      .unique();
    return hints.length === 0 && state?.rebuilding !== true;
  });

const runHourlyRefreshJob = (t: ChaosBackend) => runExpectingOnlyInjectedFailures(() => t.action(internal.cronJobs.run, { job: 'views-refresh' }));

const settle = async (t: ChaosBackend) => {
  let hourlyJobRanSinceLastWork = false;
  for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
    await runDueJobs(t);
    if ((await pendingJobs(t)).length > 0) {
      const next = await nextJobAt(t);
      advanceClock(Math.max(0, (next ?? Date.now()) - Date.now()));
      hourlyJobRanSinceLastWork = false;
      continue;
    }
    if (hourlyJobRanSinceLastWork && (await refreshIsIdle(t))) return;
    await runHourlyRefreshJob(t);
    hourlyJobRanSinceLastWork = true;
    if ((await pendingJobs(t)).length === 0 && !(await refreshIsIdle(t))) advanceClock(SETTLE_STEP_MS);
  }
  throw new Error(`the views did not settle within ${MAX_SETTLE_ROUNDS} rounds`);
};

const buildSeedWorld = async (seed: SeedWorld) => {
  const t = chaosBackend();
  await t.mutation(internal.ingest.upsertMeets, {
    rows: MEET_ROWS.map(({ name, sourceId, startDate, endDate, timeZone, status, federation }) => ({
      name,
      sourceId,
      startDate,
      endDate,
      timeZone,
      status,
      federation,
      venueName: `${name} Hall`,
      venueStreet: '1 Main St',
      venueCity: 'Springfield',
      venueState: 'OR',
      venueZip: '97477',
    })),
  });
  await t.mutation(internal.ingest.setMeetResultTitles, { meet: 'Spring Open', titles: [LINKED_TITLE] });
  for (const write of [...seed.results, ...seed.rosters]) await applyWrite(t, write);
  await settle(t);
  return t;
};

const checkEveryStep = async (t: ChaosBackend, oracle: ReturnType<typeof viewOracle>, label: string) => {
  expect(await historyMismatches(t), `histories after ${label}`).toEqual([]);
  expect(freshViewProblems(await storedViews(t), await oracle(t)), `views served as fresh after ${label}`).toEqual([]);
};

it('serves no view as fresh that a rebuild from scratch would not build, and converges to that rebuild, under interleaved writes, jobs, clock jumps and failed builds', async () => {
  await fc.assert(
    fc.asyncProperty(seedWorld, fc.array(command, { minLength: 1, maxLength: 18 }), async (seed, commands) => {
      clock.restartClock();
      const t = await buildSeedWorld(seed);
      const oracle = viewOracle();
      await checkEveryStep(t, oracle, 'the seed');
      for (const [index, next] of commands.entries()) {
        await applyCommand(t, next);
        await checkEveryStep(t, oracle, `command ${index} (${next.kind})`);
      }
      await settle(t);
      expect(await historyMismatches(t)).toEqual([]);
      expect(settledViewProblems(await storedViews(t), await oracle(t))).toEqual([]);
    }),
  );
});
