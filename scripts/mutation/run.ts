import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as Effect from 'effect/Effect';

import { runCommand } from '../effects/child-process';
import { runScript } from '../effects/run-script';
import { attempt, ScriptError } from '../effects/script-error';
import {
  dryRunGh,
  fileMutationIssues,
  moduleScores,
  MUTATION_FLOORS_PATH,
  parseFloors,
  raisedFloors,
  regressionsBelowFloors,
  renderFloors,
  type Gh,
  type ModuleScore,
  type MutationFloors,
} from './ratchet';
import {
  isMutationArea,
  jestConfig,
  jestConfigPath,
  MUTATION_AREAS,
  MUTATION_REPORT_DIRECTORY,
  MUTATION_WORK_DIRECTORY,
  mutationRuns,
  reportPath,
  runForModule,
  runnerConcurrency,
  strykerConfig,
  strykerConfigPath,
  type MutationArea,
  type MutationRun,
} from './targets';

const ROOT = resolve(__dirname, '..', '..');

const realGh: Gh = (args) => execFileSync('gh', [...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const prepareStryker = (run: MutationRun, concurrency: number) =>
  attempt(() => {
    const missing = [...run.mutate, ...run.tests].filter((path) => !existsSync(join(ROOT, path)));
    if (missing.length) throw new Error(`${run.name} lists files that do not exist: ${missing.join(', ')}`);
    rmSync(join(ROOT, reportPath(run)), { force: true });
    writeFileSync(join(ROOT, jestConfigPath(run)), jestConfig(run.tests));
    writeFileSync(join(ROOT, strykerConfigPath(run)), strykerConfig(run, concurrency));
  });

const runStryker = Effect.fnUntraced(function* (run: MutationRun, concurrency: number) {
  yield* prepareStryker(run, concurrency);
  console.log(`[mutation] ${run.name}: ${run.mutate.length} modules against ${run.tests.length} test files, ${concurrency} workers`);
  const startedAt = Date.now();
  const status = yield* runCommand(
    join(ROOT, 'node_modules', '.bin', 'stryker'),
    ['run', strykerConfigPath(run)],
    { cwd: ROOT, stdio: 'inherit' },
    ['SIGINT', 'SIGTERM'],
  );
  console.log(`[mutation] ${run.name}: Stryker finished in ${Math.round((Date.now() - startedAt) / 1000)} s`);
  if (status !== 0) return yield* new ScriptError({ message: `Stryker ${run.name} failed with exit ${status}` });
});

const reportFailure = (error: { message: string }) => Effect.sync(() => console.error(`[mutation] ${error.message}`));

const readReportScores = (run: MutationRun): ModuleScore[] => {
  const report: unknown = JSON.parse(readFileSync(join(ROOT, reportPath(run)), 'utf8'));
  return moduleScores(report).filter((module) => run.mutate.includes(module.file));
};

const readFloors = (): MutationFloors => {
  const floors: unknown = JSON.parse(readFileSync(join(ROOT, MUTATION_FLOORS_PATH), 'utf8'));
  return parseFloors(floors);
};

const printScores = (scores: readonly ModuleScore[], floors: MutationFloors) => {
  for (const module of scores) {
    const floor = floors[module.file];
    const floorText = floor === undefined ? '  none' : floor.toFixed(1).padStart(5);
    console.log(`[mutation] ${module.score.toFixed(1).padStart(5)}  floor ${floorText}  ${module.undetected} surviving  ${module.file}`);
  }
};

type RatchetOptions = { writeFloors: boolean; runUrl: string | undefined; dryRun: boolean };

const ratchet = (scores: readonly ModuleScore[], floors: MutationFloors, options: RatchetOptions): boolean => {
  printScores(scores, floors);
  if (options.writeFloors) {
    writeFileSync(join(ROOT, MUTATION_FLOORS_PATH), renderFloors(raisedFloors(scores, floors)));
    console.log(`[mutation] Raised ${MUTATION_FLOORS_PATH} to every score at or above its floor`);
  }
  const regressions = regressionsBelowFloors(scores, floors);
  for (const regression of regressions) {
    console.error(`[mutation] ${regression.file} scored ${regression.score}, below its floor of ${regression.floor}`);
  }
  if (regressions.length && options.runUrl) {
    const gh = options.dryRun ? dryRunGh((line) => console.log(line)) : realGh;
    for (const action of fileMutationIssues(regressions, scores, options.runUrl, gh)) {
      console.log(`[mutation] ${action.kind} ${action.issue === null ? 'an issue' : `#${action.issue}`} for ${action.fingerprint}`);
    }
  }
  return regressions.length === 0;
};

const chosenRuns = (positionals: readonly string[], module: string | undefined): MutationRun[] => {
  if (module !== undefined) {
    const run = runForModule(module);
    if (run === null) throw new Error(`${module} is not a mutation target; list it in scripts/mutation/targets.ts`);
    return [run];
  }
  const unknown = positionals.filter((name) => !isMutationArea(name));
  if (unknown.length) throw new Error(`Unknown mutation areas: ${unknown.join(', ')}. Areas: ${MUTATION_AREAS.join(', ')}`);
  const areas: MutationArea[] = positionals.length ? positionals.filter(isMutationArea) : [...MUTATION_AREAS];
  return mutationRuns(areas);
};

const commandLine = () =>
  parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      module: { type: 'string' },
      'skip-ratchet': { type: 'boolean', default: false },
      'reports-only': { type: 'boolean', default: false },
      'write-floors': { type: 'boolean', default: false },
      'issues-for-run': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

const runEveryStryker = Effect.fnUntraced(function* (runs: readonly MutationRun[]) {
  const concurrency = yield* attempt(() => {
    mkdirSync(join(ROOT, MUTATION_WORK_DIRECTORY), { recursive: true });
    return runnerConcurrency(process.env.MUTATION_CONCURRENCY);
  });
  yield* Effect.forEach(runs, (run) => runStryker(run, concurrency).pipe(Effect.catch(reportFailure)), { discard: true });
});

const main = Effect.gen(function* () {
  const { values, positionals } = yield* attempt(commandLine);
  const floors = yield* attempt(readFloors);
  const runs = yield* attempt(() => chosenRuns(positionals, values.module));
  yield* attempt(() => mkdirSync(join(ROOT, MUTATION_REPORT_DIRECTORY), { recursive: true }));
  if (!values['reports-only']) yield* runEveryStryker(runs);
  const hasReport = (run: MutationRun) => existsSync(join(ROOT, reportPath(run)));
  const reported = runs.filter(hasReport);
  const missing = runs.filter((run) => !hasReport(run));
  const scores = yield* attempt(() => reported.flatMap(readReportScores));
  const heldFloors = yield* attempt(() => {
    if (values['skip-ratchet']) {
      printScores(scores, floors);
      return true;
    }
    return ratchet(scores, floors, { writeFloors: values['write-floors'], runUrl: values['issues-for-run'], dryRun: values['dry-run'] });
  });
  if (missing.length) {
    console.error(`[mutation] No report from ${missing.map((run) => run.name).join(', ')}; that run failed before it finished`);
  }
  return heldFloors && missing.length === 0 ? 0 : 1;
});

void runScript(main, '[mutation] ');
