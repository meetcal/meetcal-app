import { createHash } from 'node:crypto';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { attempt, type ScriptError } from '../effects/script-error';

export const MUTATION_FLOORS_PATH = 'scripts/mutation/floors.json';
export const MUTATION_ISSUE_LABEL = 'mutation';
export const MAX_SURVIVORS_PER_ISSUE = 25;
export const MAX_REGRESSIONS_PER_RUN = 10;
export const MAX_OPEN_ISSUES_READ = 200;
const MAX_MODULES = 500;
const MAX_MUTANTS_PER_MODULE = 20_000;
const MAX_REPLACEMENT_CHARS = 120;

const DETECTED = new Set(['Killed', 'Timeout']);
const UNDETECTED = new Set(['Survived', 'NoCoverage']);

export type Survivor = { file: string; line: number; mutator: string; replacement: string | null; covered: boolean };
export type ModuleScore = { file: string; detected: number; undetected: number; score: number; survivors: Survivor[] };
export type MutationFloors = Readonly<Record<string, number>>;
export type Regression = { file: string; floor: number; score: number; survivors: Survivor[]; fingerprint: string };
export type Gh = (args: readonly string[]) => Effect.Effect<string, ScriptError>;
export type IssueAction = { kind: 'created' | 'commented'; fingerprint: string; issue: number | null };

export class RatchetInputInvalid extends Data.TaggedError('RatchetInputInvalid')<{ message: string }> {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const scoreFloor = (detected: number, undetected: number): number => {
  const total = detected + undetected;
  return total === 0 ? 100 : Math.floor((detected / total) * 1000) / 10;
};

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const startLine = (location: unknown): number => {
  const start = isRecord(location) ? location.start : undefined;
  const line = isRecord(start) ? start.line : undefined;
  return typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : 0;
};

const shortReplacement = (replacement: string | null): string | null =>
  replacement === null ? null : replacement.replace(/\s+/g, ' ').slice(0, MAX_REPLACEMENT_CHARS);

const moduleScore = Effect.fnUntraced(function* (file: string, mutants: readonly unknown[]) {
  if (mutants.length > MAX_MUTANTS_PER_MODULE) {
    return yield* new RatchetInputInvalid({
      message: `${file} has more than ${MAX_MUTANTS_PER_MODULE} mutants; split the module before mutating it`,
    });
  }
  let detected = 0;
  const survivors: Survivor[] = [];
  for (const mutant of mutants) {
    if (!isRecord(mutant)) continue;
    const status = text(mutant.status) ?? '';
    if (DETECTED.has(status)) detected++;
    if (!UNDETECTED.has(status)) continue;
    survivors.push({
      file,
      line: startLine(mutant.location),
      mutator: text(mutant.mutatorName) ?? 'unknown',
      replacement: shortReplacement(text(mutant.replacement)),
      covered: status === 'Survived',
    });
  }
  survivors.sort((left, right) => left.line - right.line || left.mutator.localeCompare(right.mutator));
  const score: ModuleScore = { file, detected, undetected: survivors.length, score: scoreFloor(detected, survivors.length), survivors };
  return score;
});

const mutantsOf = (result: unknown): unknown[] => (isRecord(result) && Array.isArray(result.mutants) ? result.mutants : []);

export const moduleScores = Effect.fnUntraced(function* (report: unknown) {
  const files = isRecord(report) ? report.files : undefined;
  if (!isRecord(files)) return yield* new RatchetInputInvalid({ message: 'A mutation report must have a "files" object' });
  const entries = Object.entries(files);
  if (entries.length > MAX_MODULES) {
    return yield* new RatchetInputInvalid({ message: `A mutation report lists more than ${MAX_MODULES} files` });
  }
  const scores = yield* Effect.forEach(entries, ([file, result]) => moduleScore(file.replaceAll('\\', '/'), mutantsOf(result)));
  return scores.sort((left, right) => left.file.localeCompare(right.file));
});

const floorOf = (file: string, floor: unknown): Effect.Effect<number, RatchetInputInvalid> => {
  if (typeof floor !== 'number' || !Number.isFinite(floor) || floor < 0 || floor > 100) {
    return Effect.fail(new RatchetInputInvalid({ message: `${MUTATION_FLOORS_PATH}: ${file} must have a score from 0 to 100` }));
  }
  return Effect.succeed(floor);
};

export const parseFloors = Effect.fnUntraced(function* (value: unknown) {
  if (!isRecord(value)) {
    return yield* new RatchetInputInvalid({ message: `${MUTATION_FLOORS_PATH} must be an object of module paths to scores` });
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_MODULES) {
    return yield* new RatchetInputInvalid({ message: `${MUTATION_FLOORS_PATH} lists more than ${MAX_MODULES} modules` });
  }
  const floors: MutationFloors = Object.fromEntries(
    yield* Effect.forEach(entries, ([file, floor]) => Effect.map(floorOf(file, floor), (valid) => [file, valid] as const)),
  );
  return floors;
});

export const fingerprintOf = (...parts: readonly string[]): string =>
  createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);

export const regressionsBelowFloors = (scores: readonly ModuleScore[], floors: MutationFloors): Regression[] =>
  scores
    .flatMap((module) => {
      const floor = floors[module.file];
      if (floor === undefined || module.score >= floor) return [];
      return [
        {
          file: module.file,
          floor,
          score: module.score,
          survivors: module.survivors.slice(0, MAX_SURVIVORS_PER_ISSUE),
          fingerprint: fingerprintOf(MUTATION_ISSUE_LABEL, module.file),
        },
      ];
    })
    .slice(0, MAX_REGRESSIONS_PER_RUN);

export const raisedFloors = (scores: readonly ModuleScore[], floors: MutationFloors): MutationFloors => {
  const raised: Record<string, number> = { ...floors };
  for (const module of scores) raised[module.file] = Math.max(floors[module.file] ?? 0, module.score);
  return Object.fromEntries(Object.entries(raised).sort(([left], [right]) => left.localeCompare(right)));
};

export const floorsLoweredSinceMaster = (
  floors: MutationFloors,
  onMaster: MutationFloors | null,
  targets: ReadonlySet<string>,
): string[] => {
  if (onMaster === null) return [];
  return Object.entries(onMaster).flatMap(([file, masterFloor]) => {
    const floor = floors[file];
    if (floor === undefined) {
      return targets.has(file) ? [`${file} lost its floor of ${masterFloor} while it is still a mutation target`] : [];
    }
    return floor < masterFloor
      ? [`${file} fell from ${masterFloor} to ${floor}; add the test that kills the surviving mutant instead`]
      : [];
  });
};

export const renderFloors = (floors: MutationFloors): string => `${JSON.stringify(floors, null, 2)}\n`;

export const fingerprintLine = (fingerprint: string): string => `Fingerprint: \`${fingerprint}\``;

export const fenced = (body: string, language: string): string => {
  const longestBackticks = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longestBackticks + 1));
  return `${fence}${language}\n${body}\n${fence}`;
};

export const survivorLine = (survivor: Survivor): string => {
  const uncovered = survivor.covered ? '' : ' (no test runs this line)';
  const replacement = survivor.replacement === null ? '' : `: \`${survivor.replacement.replaceAll('`', "'")}\``;
  return `- \`${survivor.file}:${survivor.line}\` ${survivor.mutator}${uncovered}${replacement}`;
};

const regressionLines = (regression: Regression, runUrl: string, total: number): string[] => {
  const shown = regression.survivors.length;
  return [
    `- Module: \`${regression.file}\``,
    `- Score: ${regression.score} (floor ${regression.floor})`,
    `- Run: ${runUrl}`,
    '',
    `Surviving mutants${total > shown ? ` (first ${shown}; the run's report has all ${total})` : ''}:`,
    '',
    ...regression.survivors.map(survivorLine),
    '',
    'Each surviving mutant is a change to the code that no test noticed. Add the test that fails on it; never lower the floor. Rerun with:',
    '',
    fenced(`bun scripts/mutation/run.ts --module ${regression.file}`, 'sh'),
  ];
};

const issueBody = (regression: Regression, runUrl: string, total: number): string =>
  [
    'The weekly mutation run found tests that no longer notice broken code.',
    '',
    ...regressionLines(regression, runUrl, total),
    '',
    fingerprintLine(regression.fingerprint),
  ].join('\n');

const issueComment = (regression: Regression, runUrl: string, total: number): string =>
  ['The weekly mutation run is still below this floor.', '', ...regressionLines(regression, runUrl, total)].join('\n');

const readOpenIssues = Effect.fnUntraced(function* (gh: Gh) {
  const answer = yield* gh(['issue', 'list', '--state', 'open', '--label', MUTATION_ISSUE_LABEL, '--limit', String(MAX_OPEN_ISSUES_READ), '--json', 'number,body']);
  const listed = yield* attempt((): unknown => JSON.parse(answer));
  if (!Array.isArray(listed)) return yield* new RatchetInputInvalid({ message: 'gh issue list did not return a list' });
  return listed.flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const { number, body } = entry;
    return typeof number === 'number' && typeof body === 'string' ? [{ number, body }] : [];
  });
});

const createdIssueNumber = (output: string): number | null => {
  const number = Number(/\/issues\/(\d+)/.exec(output)?.[1] ?? Number.NaN);
  return Number.isSafeInteger(number) ? number : null;
};

export const fileMutationIssues = Effect.fnUntraced(function* (
  regressions: readonly Regression[],
  scores: readonly ModuleScore[],
  runUrl: string,
  gh: Gh,
) {
  const totals = new Map(scores.map((module) => [module.file, module.undetected]));
  yield* gh([
    'label',
    'create',
    MUTATION_ISSUE_LABEL,
    '--color',
    'D93F0B',
    '--description',
    'A module fell below its mutation score floor in the weekly mutation run',
    '--force',
  ]);
  const open = yield* readOpenIssues(gh);
  const fileIssue = Effect.fnUntraced(function* (regression: Regression) {
    const total = totals.get(regression.file) ?? regression.survivors.length;
    const existing = open.find((issue) => issue.body.includes(fingerprintLine(regression.fingerprint)));
    if (existing !== undefined) {
      yield* gh(['issue', 'comment', String(existing.number), '--body', issueComment(regression, runUrl, total)]);
      const commented: IssueAction = { kind: 'commented', fingerprint: regression.fingerprint, issue: existing.number };
      return commented;
    }
    const answer = yield* gh([
      'issue',
      'create',
      '--title',
      `Mutation score fell below its floor in ${regression.file}`,
      '--label',
      MUTATION_ISSUE_LABEL,
      '--body',
      issueBody(regression, runUrl, total),
    ]);
    const created: IssueAction = { kind: 'created', fingerprint: regression.fingerprint, issue: createdIssueNumber(answer) };
    return created;
  });
  return yield* Effect.forEach(regressions, fileIssue);
});

export const dryRunGh =
  (log: (line: string) => void): Gh =>
  (args) =>
    Effect.sync(() => {
      log(`[dry run] gh ${args.map((arg) => JSON.stringify(arg)).join(' ')}`);
      return args[0] === 'issue' && args[1] === 'list' ? '[]' : '';
    });
