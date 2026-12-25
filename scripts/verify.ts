import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as Effect from 'effect/Effect';

import { changedPaths } from './check/change-scope';
import { runCommand } from './effects/child-process';
import { runScript } from './effects/run-script';
import { attempt, ScriptError } from './effects/script-error';
import { temporaryDirectory } from './effects/temporary-directory';
import { askToRead, questionsFor } from './verify/questions';
import { linesChangedSinceMaster, linesThatRead, unmergedPaths, whatWasChecked } from './verify/read-diff';
import { checksLeftToGitHub, chooseTests, isTestFile, verdict, verifySteps, type StepResult, type VerifyStep } from './verify/steps';

const CHECKS_AT_ONCE = 3;
const FAILURE_LINES_SHOWN = 60;

const isInstalled = (program: string) => spawnSync(program, ['--version'], { stdio: 'ignore' }).status === 0;

const testsThatRead = (paths: readonly string[]): string[] =>
  paths.flatMap((path) => spawnSync('git', ['grep', '-lF', '--untracked', path, '--', '*.test.ts', '*.test.tsx'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean));

const testsThatImport = (paths: readonly string[]): string[] => {
  const sources = paths.filter((path) => /\.(?:tsx?|json|sql)$/.test(path) && existsSync(path));
  if (sources.length === 0) return [];
  const listed = execFileSync('bunx', ['jest', '--ci', '--watchman=false', '--listTests', '--findRelatedTests', ...sources], { encoding: 'utf8' });
  return listed.split('\n').filter(Boolean).map((path) => relative(process.cwd(), path)).filter(isTestFile);
};

const relatedTests = (paths: readonly string[]): string[] => {
  const readAsText = paths.filter((path) => /\.(?:rs|swift|kt)$/.test(path));
  return [...new Set([...testsThatImport(paths), ...testsThatRead(readAsText)])];
};

const withOutputIn = <A, E>(path: string, run: (output: number) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(attempt(() => openSync(path, 'w')), run, (output) => Effect.sync(() => closeSync(output)));

const runStep = Effect.fnUntraced(function* (step: VerifyStep, outputPath: string) {
  if (step.program !== undefined && !isInstalled(step.program)) {
    console.log(`not run  ${step.name}: ${step.program} is not installed`);
    return { name: step.name, outcome: 'not run', detail: `${step.program} is not installed` } satisfies StepResult;
  }
  const [program = '', ...args] = step.command;
  const status = yield* withOutputIn(outputPath, (output) => runCommand(program, args, { cwd: step.cwd, stdio: ['ignore', output, output] }));
  const outcome = status === 0 ? 'passed' : 'failed';
  console.log(`${outcome}   ${step.name}`);
  if (outcome === 'failed') console.log(readFileSync(outputPath, 'utf8').trimEnd().split('\n').slice(-FAILURE_LINES_SHOWN).join('\n'));
  return { name: step.name, outcome, detail: '' } satisfies StepResult;
});

const main = Effect.gen(function* () {
  const unmerged = yield* attempt(unmergedPaths);
  if (unmerged.length > 0) return yield* new ScriptError({ message: `Finish the merge first: ${unmerged.join(', ')} still has conflicts` });
  const checked = yield* attempt(whatWasChecked);
  const paths = yield* attempt(changedPaths);
  if (paths === null) return yield* new ScriptError({ message: 'Could not read what changed since origin/master: run git fetch origin' });
  if (paths.length === 0) {
    console.log('Nothing changed since origin/master.');
    return 0;
  }
  const { files, leftToGitHub } = chooseTests(paths, yield* attempt(() => relatedTests(paths)));
  const outputs = yield* temporaryDirectory('meetcal-verify-');
  const results = yield* Effect.forEach(verifySteps(paths, files), (step, index) => runStep(step, join(outputs, String(index))), { concurrency: CHECKS_AT_ONCE });
  const questions = yield* attempt(() => questionsFor(linesChangedSinceMaster(), linesThatRead));
  if (questions.length > 0) console.log(askToRead(questions));
  console.log(`${checked} ${verdict(results, checksLeftToGitHub(paths, leftToGitHub))}`);
  return results.some(({ outcome }) => outcome === 'failed') ? 1 : 0;
}).pipe(Effect.scoped);

void runScript(main, '[verify] ');
