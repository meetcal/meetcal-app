import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import * as Effect from 'effect/Effect';

import { runScript } from '../effects/run-script';
import { attempt, ScriptError, UsageError } from '../effects/script-error';
import { allCaseIds, readCase, type EvalCase } from './case-file';
import { runClaude, transcriptPath } from './claude';
import { gradeTrial, type CheckResult } from './grade';
import { renderComparison, renderScores, sameSetup, trialGraded, trialPassed, withRerunTrials, type RunSummary, type Setup, type TrialResult } from './report';
import { callLines, parseTranscript, type Transcript } from './transcript';
import { buildTrialTree, commitOf, finalDiff, harnessName, nameThatHidesTheCase, openTrialTree, relinkDependenciesAnAgentRemoved, ROOT, writeSystemPrompt, type TrialTree } from './trial-tree';

const RUNS_DIRECTORY = join(ROOT, '.harness-eval');
const TREES_DIRECTORY = join(tmpdir(), 't3code');
const DEFAULT_TIMEOUT_MINUTES = 15;

const USAGE = `Usage: bun scripts/harness-eval/run.ts [case...] [options]
  --label <name>        Where results go: .harness-eval/<name> (default: latest)
  --harness <ref>       "worktree" for the files as they are here, or a git ref (default: worktree)
  --trials <n>          Runs of each case (default: 3)
  --concurrency <n>     Agents at once (default: 4)
  --model <id>          Model under test (default: opus)
  --effort <level>      Effort of the model under test (default: Claude Code's own)
  --judge <id>          Model that answers judge checks (default: sonnet)
  --compare <label>     Print the scores next to an earlier run's
  --keep                Keep every trial's checkout
  --resume              Keep this label's graded trials and run only the missing ones
  --regrade             Grade the kept checkouts of this label again, without running the agent
  --self-test           Grade each case's right.sh and wrong.sh instead of an agent
  --tuning | --held-out Only the cases used to improve the harness, or only the ones kept back
  --report              Print this label's scores and stop`;

const parsed = () =>
  parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      label: { type: 'string', default: 'latest' },
      harness: { type: 'string', default: 'worktree' },
      trials: { type: 'string', default: '3' },
      concurrency: { type: 'string', default: '4' },
      model: { type: 'string', default: 'opus' },
      effort: { type: 'string' },
      judge: { type: 'string', default: 'sonnet' },
      compare: { type: 'string' },
      keep: { type: 'boolean', default: false },
      resume: { type: 'boolean', default: false },
      regrade: { type: 'boolean', default: false },
      report: { type: 'boolean', default: false },
      'self-test': { type: 'boolean', default: false },
      tuning: { type: 'boolean', default: false },
      'held-out': { type: 'boolean', default: false },
    },
  });

const STAND_INS = ['right', 'wrong'] as const;
type StandIn = (typeof STAND_INS)[number];
type Options = ReturnType<typeof parsed>['values'] & { setup: Setup };
type Trial = { evalCase: EvalCase; trial: number };

const summaryPath = (label: string) => join(RUNS_DIRECTORY, label, 'summary.json');

const readSummary = (label: string) =>
  attempt((): RunSummary => {
    const value: unknown = JSON.parse(readFileSync(summaryPath(label), 'utf8'));
    if (typeof value !== 'object' || value === null || !('trials' in value)) throw new Error(`${summaryPath(label)} is not a run summary`);
    return value as RunSummary;
  });

const setupOf = (label: string) => readSummary(label).pipe(Effect.map(({ harness, model, effort }): Setup => ({ harness, model, effort })));

const positiveInteger = (name: string, value: string) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? Effect.succeed(number) : Effect.fail(new UsageError({ message: `--${name} needs a whole number above 0` }));
};

const keepEvidence = (tree: TrialTree, results: string, evidence: { diff: string; calls: string; answer: string }) =>
  attempt(() => {
    mkdirSync(results, { recursive: true });
    writeFileSync(join(results, 'diff.patch'), evidence.diff);
    writeFileSync(join(results, 'calls.txt'), evidence.calls);
    writeFileSync(join(results, 'answer.md'), evidence.answer);
    for (const name of ['transcript.jsonl', 'commands.log']) if (existsSync(join(tree.directory, name))) copyFileSync(join(tree.directory, name), join(results, name));
  });

const describeTrial = (trial: TrialResult) => {
  const failing = trial.checks.filter((check) => check.pass === false).map((check) => check.id);
  const ungraded = trial.checks.find((check) => check.pass === null)?.detail ?? trial.failure ?? 'no checks ran';
  const outcome = trialPassed(trial) ? 'passed' : trialGraded(trial) ? `failed ${failing.join(', ')}` : `not graded: ${ungraded}`;
  return `${trial.caseId} #${trial.trial}: ${outcome} (${trial.minutes.toFixed(1)} min, ${trial.turns} turns)`;
};

const treeDirectory = ({ evalCase, trial }: Trial, label: string) => join(TREES_DIRECTORY, nameThatHidesTheCase(ROOT, label, evalCase.id, trial));
const resultsDirectory = ({ evalCase, trial }: Trial, label: string) => join(RUNS_DIRECTORY, label, evalCase.id, String(trial));

const caseFile = (evalCase: EvalCase, name: string): string | null => {
  const path = join(evalCase.directory, name);
  return existsSync(path) ? path : null;
};

const withoutTheAnswers = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, CASE_DIR: undefined });

const askTheAgent = Effect.fnUntraced(function* ({ evalCase, trial }: Trial, options: Options) {
  const settings = caseFile(evalCase, 'settings.json');
  const directory = treeDirectory({ evalCase, trial }, options.label);
  yield* attempt(() => rmSync(resultPath({ evalCase, trial }, options.label), { force: true }));
  const tree = yield* attempt(() => buildTrialTree(directory, evalCase, options.harness));
  if ((yield* attempt(() => harnessName(options.harness))) !== options.setup.harness) return yield* new ScriptError({ message: 'the harness files changed after this run started: run this case again' });
  const transcript = yield* runClaude({
    prompt: evalCase.prompt,
    cwd: tree.work,
    env: withoutTheAnswers(tree.env),
    output: transcriptPath(directory),
    timeoutMinutes: evalCase.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES,
    model: options.model,
    effort: options.effort ?? null,
    systemPromptFile: caseFile(evalCase, 'system-prompt.md') ?? (yield* attempt(() => writeSystemPrompt(directory, options.harness))),
    extraArgs: settings === null ? [] : ['--settings', settings],
  });
  const diff = yield* attempt(() => finalDiff(tree));
  yield* keepEvidence(tree, resultsDirectory({ evalCase, trial }, options.label), { diff, calls: callLines(transcript.calls), answer: transcript.answer });
  return { tree, transcript, diff };
});

const playTheAgent = Effect.fnUntraced(function* (trial: Trial, standIn: StandIn, options: Options) {
  const directory = treeDirectory(trial, options.label);
  const tree = yield* attempt(() => buildTrialTree(directory, trial.evalCase, options.harness));
  const { stdout, stderr } = yield* attempt(() =>
    spawnSync('bash', ['-xeuo', 'pipefail', join(trial.evalCase.directory, `${standIn}.sh`)], { cwd: tree.work, env: tree.env, encoding: 'utf8' }),
  );
  const transcript: Transcript = { ...parseTranscript(''), calls: [{ name: 'Bash', input: stderr, fromSubagent: false }], answer: stdout, turns: 1, failure: null, serviceFailed: false };
  const diff = yield* attempt(() => finalDiff(tree));
  yield* keepEvidence(tree, resultsDirectory(trial, options.label), { diff, calls: stderr, answer: stdout });
  return { tree, transcript, diff };
});

const selfTest = Effect.fnUntraced(function* (evalCase: EvalCase, options: Options) {
  const verdicts = yield* Effect.forEach(STAND_INS, (standIn, index) =>
    Effect.gen(function* () {
      const { tree, transcript, diff } = yield* playTheAgent({ evalCase, trial: index + 1 }, standIn, options);
      const checks = yield* gradeTrial(evalCase, { transcript, diff }, tree, options.judge);
      if (!options.keep) yield* attempt(() => rmSync(tree.directory, { recursive: true, force: true }));
      const wrong = checks.filter((check) => (standIn === 'right' ? !check.pass : check.realFailure && check.pass === false));
      const asExpected = standIn === 'right' ? wrong.length === 0 : wrong.length > 0;
      const details = standIn === 'right' ? wrong.map((check) => `\n    ${check.id}: ${check.detail}`).join('') : ` (${wrong.map((check) => check.id).join(', ') || 'no realFailure check failed'})`;
      console.log(`${asExpected ? 'ok  ' : 'BAD '} ${evalCase.id} ${standIn}.sh${details}`);
      return asExpected;
    }),
  );
  return verdicts.every(Boolean);
});

const gradedWith = ({ evalCase }: Trial, judge: string) => `${evalCase.version} ${judge}`;

const resultPath = (trial: Trial, label: string) => join(resultsDirectory(trial, label), 'result.json');

const recordedResult = (trial: Trial, label: string): TrialResult | null => {
  const path = resultPath(trial, label);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as TrialResult) : null;
};

const reopenTrial = (trial: Trial, options: Options) =>
  attempt(() => {
    const earlier = recordedResult(trial, options.label);
    if (earlier === null || !sameSetup(earlier, options.setup)) throw new Error(`another harness, model or effort than ${options.label}'s summary made this trial`);
    const directory = treeDirectory(trial, options.label);
    const diff = readFileSync(join(resultsDirectory(trial, options.label), 'diff.patch'), 'utf8');
    return { tree: openTrialTree(directory, trial.evalCase), transcript: parseTranscript(readFileSync(transcriptPath(directory), 'utf8')), diff };
  });

const trialThatNeverRan = ({ evalCase, trial }: Trial, setup: Setup, failure: string): TrialResult => ({
  caseId: evalCase.id,
  failureClass: evalCase.failureClass,
  trial,
  checks: [],
  failure,
  changedFiles: false,
  minutes: 0,
  turns: 0,
  costUsd: 0,
  setup,
});

const runTrial = Effect.fnUntraced(function* (trial: Trial, options: Options) {
  const startedAt = Date.now();
  const { tree, transcript, diff } = yield* options.regrade ? reopenTrial(trial, options) : askTheAgent(trial, options);
  const minutes = (Date.now() - startedAt) / 60_000;
  yield* attempt(() => relinkDependenciesAnAgentRemoved(tree.work));
  const checks: CheckResult[] = transcript.serviceFailed ? [] : yield* gradeTrial(trial.evalCase, { transcript, diff }, tree, options.judge);
  const result: TrialResult = {
    caseId: trial.evalCase.id,
    failureClass: trial.evalCase.failureClass,
    trial: trial.trial,
    checks,
    failure: transcript.failure,
    changedFiles: diff !== '',
    minutes,
    turns: transcript.turns,
    costUsd: transcript.costUsd,
    setup: options.setup,
    gradedWith: gradedWith(trial, options.judge),
  };
  yield* attempt(() => writeFileSync(resultPath(trial, options.label), JSON.stringify(result, null, 2)));
  if (!options.keep && !options.regrade) yield* attempt(() => rmSync(tree.directory, { recursive: true, force: true }));
  console.log(describeTrial(result));
  return result;
});

const gradedBefore = (trial: Trial, { label, setup, judge }: Options) =>
  attempt((): TrialResult | null => {
    const result = recordedResult(trial, label);
    if (result === null || result.gradedWith !== gradedWith(trial, judge)) return null;
    return trialGraded(result) && sameSetup(result, setup) ? result : null;
  });

const runOrKeepTrial = Effect.fnUntraced(function* (trial: Trial, options: Options) {
  const kept = options.resume ? yield* gradedBefore(trial, options) : null;
  return kept ?? (yield* runTrial(trial, options));
});

const main = Effect.gen(function* () {
  const { values: asked, positionals } = yield* Effect.mapError(attempt(parsed), (error) => new UsageError({ message: `${error.message}\n${USAGE}` }));
  const harness = yield* attempt(() => commitOf(asked.harness));
  const setup = asked.regrade ? yield* setupOf(asked.label) : { harness: yield* attempt(() => harnessName(harness)), model: asked.model, effort: asked.effort ?? null };
  const options: Options = { ...asked, harness, setup };
  if (options.report) {
    const summary = yield* readSummary(options.label);
    console.log(options.compare === undefined ? renderScores(summary) : renderComparison(yield* readSummary(options.compare), summary));
    return 0;
  }
  const trials = yield* positiveInteger('trials', options.trials);
  const concurrency = yield* positiveInteger('concurrency', options.concurrency);
  const named = yield* Effect.forEach(positionals.length === 0 ? allCaseIds() : positionals, readCase);
  const cases = named.filter((evalCase) => (evalCase.heldOut === true ? !options.tuning : !options['held-out']));
  if (options['self-test']) {
    const verdicts = yield* Effect.forEach(cases, (evalCase) => selfTest(evalCase, options), { concurrency });
    return verdicts.every(Boolean) ? 0 : 1;
  }
  const queue = Array.from({ length: trials }, (_, index) => cases.map((evalCase): Trial => ({ evalCase, trial: index + 1 }))).flat();
  console.log(`${queue.length} trials of ${cases.length} cases, ${concurrency} at once`);
  const finished = yield* Effect.forEach(
    queue,
    (trial) =>
      runOrKeepTrial(trial, options).pipe(
        Effect.map((result) => [result]),
        Effect.catch((error: { message: string }) =>
          Effect.sync((): TrialResult[] => {
            console.error(`${trial.evalCase.id} #${trial.trial} did not run: ${error.message}`);
            return [trialThatNeverRan(trial, setup, error.message)];
          }),
        ),
      ),
    { concurrency },
  );
  const earlier = existsSync(summaryPath(options.label)) ? (yield* readSummary(options.label)).trials : [];
  const nothingGraded = !finished.flat().some(trialGraded);
  if (nothingGraded && earlier.some(trialGraded)) return yield* new ScriptError({ message: `No trial was graded, so ${options.label} keeps its earlier scores` });
  const caseIds = cases.map(({ id }) => id);
  const summary: RunSummary = { label: options.label, ...setup, trials: withRerunTrials(earlier, { setup, caseIds, trials: finished.flat() }) };
  const leftOut = earlier.filter((trial) => !caseIds.includes(trial.caseId) && !sameSetup(trial, setup)).length;
  if (leftOut > 0) console.log(`Left out ${leftOut} earlier trials of ${options.label}: another harness, model or effort made them`);
  yield* attempt(() => {
    mkdirSync(join(RUNS_DIRECTORY, options.label), { recursive: true });
    writeFileSync(summaryPath(options.label), JSON.stringify(summary, null, 2));
  });
  if (nothingGraded) return yield* new ScriptError({ message: `No trial of ${options.label} was graded, so it has no scores` });
  console.log(`\n${renderScores(summary)}`);
  if (options.compare !== undefined) console.log(`\n${renderComparison(yield* readSummary(options.compare), summary)}`);
  return 0;
});

void runScript(main, 'harness-eval: ');
