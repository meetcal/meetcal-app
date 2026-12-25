import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import * as Effect from 'effect/Effect';

import { errorMessage } from '../convex/lib/errors';
import { fetchWidgetPage } from '../convex/scrapers/meets';
import { readAllWidgetPages, widgetPageUrl } from '../convex/scrapers/parse/meets';
import { runScript } from './effects/run-script';
import { attempt, ScriptError, UsageError } from './effects/script-error';
import { acceptLatest, baselineOf, saveLatest } from './verify-scrapers/baselines';
import { unavailableChecks } from './verify-scrapers/checks';
import { deploymentOf, readTables } from './verify-scrapers/convex-state';
import { FEDERATIONS, selectedJobs, VERIFIED_JOBS, type Federation, type Row } from './verify-scrapers/jobs';
import type { TableRows } from './verify-scrapers/memory-convex';
import { liveTransport } from './verify-scrapers/network';
import { recordGolden } from './verify-scrapers/record';
import { passes, REPORT_VERSION, reportText, type JobReport, type Report } from './verify-scrapers/report';
import { jobNotVerified, runJob, tablesFor, verifyJob } from './verify-scrapers/run';
import { reportHtml } from './verify-scrapers/viewer';

const OUTPUT_ROOT = join(import.meta.dirname, '../.verify-scrapers');

const USAGE = `Usage: bun run verify-scrapers [--federation ${FEDERATIONS.join('|')}] [--job <cron job>] [--only <source>] [--prod] [--json]
       bun run verify-scrapers --accept [--federation …] [--job …]
       bun run verify-scrapers --record --job <cron job> [--only <source>]

Checks each federation's live pages and PDFs with the scrapers the cron jobs run, and shows what a sync would change in Convex. It never writes to Convex.
Exits 0 when nothing is wrong (changes included), 1 when a check found an error or a source could not be read, 2 for a wrong option.

  --federation  Check one federation; repeat for more
  --job         Check one cron job; repeat for more: ${Object.keys(VERIFIED_JOBS).join(', ')}
  --only        Read one source of a job with several, such as "Ohio" of wso-records
  --prod        Compare with production, read with PROD_CONVEX_DEPLOY_KEY; without it, dev, read with DEV_CONVEX_DEPLOY_KEY
  --json        Print the report as JSON
  --accept      Keep the last run's source text as the copy later runs compare with
  --record      Save the live answers as the job's golden snapshot`;

const commandLine = () =>
  parseArgs({
    options: {
      federation: { type: 'string', multiple: true, default: [] },
      job: { type: 'string', multiple: true, default: [] },
      only: { type: 'string', multiple: true },
      prod: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      accept: { type: 'boolean', default: false },
      record: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  }).values;

type Options = ReturnType<typeof commandLine>;

const isFederation = (value: string): value is Federation => FEDERATIONS.some((federation) => federation === value);

const usageError = (error: { message: string }) => new UsageError({ message: `${error.message}\n\n${USAGE}` });

const selection = Effect.fnUntraced(function* (options: Options) {
  const federations = options.federation.map((name) => name.toUpperCase());
  const unknown = federations.filter((name) => !isFederation(name));
  if (unknown.length) return yield* usageError({ message: `unknown federation ${unknown.join(', ')}` });
  const chosen = federations.filter(isFederation);
  const jobs = yield* attempt(() => selectedJobs({ federations: chosen, jobs: options.job })).pipe(Effect.mapError(usageError));
  if (options.only && jobs.length !== 1) return yield* usageError({ message: '--only needs one --job' });
  return { federations: chosen, jobs };
});

const baselineRoot = (deployment: string) => join(OUTPUT_ROOT, deployment);

const LISTED_BEFORE_ITS_DETAILS = {
  federation: 'USAW',
  status: 'upcoming',
  startDate: '2099-01-01',
  endDate: '2099-01-01',
  venueName: 'Unknown',
  venueStreet: 'Unknown',
  venueCity: 'Unknown',
  venueState: 'Unknown',
  venueZip: 'Unknown',
  timeZone: 'UTC',
  updatedAt: 0,
};

const everyListedMeet = async (): Promise<TableRows> => {
  const listed = await readAllWidgetPages((page) => fetchWidgetPage(widgetPageUrl('', page)));
  return { meets: listed.flatMap(({ id, name }) => (id === null ? [] : [{ name, sourceId: id, ...LISTED_BEFORE_ITS_DETAILS }])) };
};

const withoutSystemFields = ({ _id, _creationTime, ...row }: Row) => row;

const startListSeed = Effect.fnUntraced(function* ({ meets = [] }: TableRows, url: string | undefined) {
  const event = /^https:\/\/\S+\/public\/events\/(\d+)\/entries\/\d+/.exec(url ?? '')?.[1];
  const meet = meets.find((row) => event !== undefined && row.sourceId === event);
  if (!meet) return yield* usageError({ message: 'recording entries needs --only <address of a start list page of a stored, upcoming meet>' });
  return { entry_targets: [{ label: String(meet.name), url }], meets: [withoutSystemFields(meet)] };
});

const record = Effect.fnUntraced(function* (job: string, only: readonly string[] | null, stored: TableRows) {
  const recordedAt = new Date().toISOString();
  const seed = job === 'entries' ? yield* startListSeed(stored, only?.[0]) : job === 'meet-sync' ? yield* Effect.tryPromise({ try: everyListedMeet, catch: (cause) => new ScriptError({ message: errorMessage(cause), cause }) }) : {};
  const sources = job === 'entries' ? null : only;
  const run = yield* Effect.tryPromise({ try: () => runJob(job, { seed, transport: liveTransport, only: sources }), catch: (cause) => new ScriptError({ message: errorMessage(cause), cause }) });
  if (run.failure) return yield* new ScriptError({ message: `${job} did not finish, so nothing was recorded: ${errorMessage(run.failure.error)}` });
  const [unavailable] = unavailableChecks(run.exchanges);
  if (unavailable) return yield* new ScriptError({ message: `nothing was recorded: ${unavailable.message}` });
  yield* Effect.tryPromise({ try: () => recordGolden(job, sources, recordedAt, seed, run.exchanges), catch: (cause) => new ScriptError({ message: errorMessage(cause), cause }) });
  console.log(`Recorded ${run.exchanges.length} answers for ${job}. Write its expected rows with: MEETCAL_UPDATE_FIXTURES=1 bun run test:scrapers`);
  return 0;
});

const verifyAll = Effect.fnUntraced(function* (jobs: readonly string[], federations: readonly Federation[], only: readonly string[] | null, seed: TableRows, root: string, startedAt: string) {
  const reports: JobReport[] = [];
  for (const job of jobs) {
    console.error(`Checking ${VERIFIED_JOBS[job]?.label ?? job}…`);
    const verified = yield* Effect.tryPromise({
      try: async () => await verifyJob(job, { seed, transport: liveTransport, federations, only, baseline: await baselineOf(root, job) }),
      catch: (cause) => cause,
    }).pipe(Effect.catch((cause) => Effect.succeed({ report: jobNotVerified(job, cause), documents: null })));
    const { documents } = verified;
    if (documents !== null) yield* attempt(() => saveLatest(root, startedAt, job, { documents }));
    reports.push(verified.report);
  }
  return reports;
});

const quietly = <A, E>(work: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const { log, warn, error } = console;
      const progress = (...said: unknown[]) => {
        if (typeof said[0] === 'string' && said[0].startsWith('Checking ')) error(...said);
      };
      Object.assign(console, { log: () => {}, warn: () => {}, error: progress });
      return { log, warn, error };
    }),
    () => work,
    (original) => Effect.sync(() => Object.assign(console, original)),
  );

const main = Effect.gen(function* () {
  const options = yield* attempt(commandLine).pipe(Effect.mapError(usageError));
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const { federations, jobs } = yield* selection(options);
  const deployment = yield* attempt(() => deploymentOf(options.prod, process.env));
  const root = baselineRoot(deployment.name);
  if (options.accept) {
    const accepted = yield* attempt(() => acceptLatest(root, jobs));
    console.log(accepted.length ? `Later runs compare with the text of the last run for: ${accepted.join(', ')}` : 'No run to accept yet: run bun run verify-scrapers first');
    return accepted.length ? 0 : 1;
  }
  const only = options.only ?? null;
  const [job] = jobs;
  if (options.record) {
    if (jobs.length !== 1 || job === undefined) return yield* usageError({ message: '--record needs one --job' });
    return yield* record(job, only, job === 'entries' ? yield* readTables(deployment, ['meets']) : {});
  }
  const startedAt = new Date().toISOString();
  const seed = yield* readTables(deployment, tablesFor(jobs));
  const report: Report = {
    version: REPORT_VERSION,
    generatedAt: startedAt,
    deployment: { name: deployment.name, production: deployment.production },
    jobs: yield* quietly(verifyAll(jobs, federations, only, seed, root, startedAt)),
  };
  yield* attempt(() => {
    mkdirSync(OUTPUT_ROOT, { recursive: true });
    writeFileSync(join(OUTPUT_ROOT, 'report.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(OUTPUT_ROOT, 'report.html'), reportHtml(report));
  });
  console.log(options.json ? JSON.stringify(report, null, 2) : `${reportText(report)}\n\nSide-by-side page: ${join(OUTPUT_ROOT, 'report.html')} (or bun run verify-scrapers:view)`);
  return report.jobs.every(passes) ? 0 : 1;
});

await runScript(main, 'verify-scrapers: ');
process.exit();
