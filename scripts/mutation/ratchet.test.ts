import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as Effect from 'effect/Effect';

import { dryRunGh, type Gh } from '../effects/gh';
import {
  fenced,
  fileMutationIssues,
  fingerprintLine,
  floorsLoweredSinceMaster,
  MAX_REGRESSIONS_PER_RUN,
  MAX_SURVIVORS_PER_ISSUE,
  moduleScores,
  MUTATION_FLOORS_PATH,
  MUTATION_ISSUE_LABEL,
  parseFloors,
  raisedFloors,
  regressionsBelowFloors,
  renderFloors,
  scoreFloor,
  type MutationFloors,
} from './ratchet';
import { mutationTargets } from './targets';
import { defined, itemAt } from '@/test-support/checked-access';

const moduleScoresNow = (report: unknown) => Effect.runSync(moduleScores(report));
const parseFloorsNow = (value: unknown) => Effect.runSync(parseFloors(value));
const fileMutationIssuesNow = (...args: Parameters<typeof fileMutationIssues>) => Effect.runSync(fileMutationIssues(...args));

const root = resolve(__dirname, '..', '..');

const mutant = (status: string, line: number, mutatorName = 'ConditionalExpression', replacement = 'true') => ({
  id: `${line}-${status}`,
  mutatorName,
  replacement,
  status,
  location: { start: { line, column: 1 }, end: { line, column: 9 } },
});

const report = (files: Record<string, ReturnType<typeof mutant>[]>) => ({
  schemaVersion: '2',
  thresholds: { high: 80, low: 60 },
  files: Object.fromEntries(Object.entries(files).map(([path, mutants]) => [path, { language: 'typescript', source: '', mutants }])),
});

const floorsOnMaster = (): MutationFloors | null => {
  try {
    const onMaster = execFileSync('git', ['show', `origin/master:${MUTATION_FLOORS_PATH}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed: unknown = JSON.parse(onMaster);
    return parseFloorsNow(parsed);
  } catch {
    return null;
  }
};

describe('moduleScores', () => {
  it('scores each module as detected over detected plus surviving, ignoring mutants no test could judge', () => {
    const scored = itemAt(
      moduleScoresNow(
        report({
          'convex/a.ts': [
            mutant('Killed', 3),
            mutant('Timeout', 4),
            mutant('Survived', 9, 'EqualityOperator', 'a !== b'),
            mutant('NoCoverage', 2),
            mutant('CompileError', 5),
            mutant('Ignored', 6),
          ],
        }),
      ),
      0,
    );
    expect(scored).toMatchObject({ file: 'convex/a.ts', detected: 2, undetected: 2, score: 50 });
    expect(scored.survivors).toEqual([
      { file: 'convex/a.ts', line: 2, mutator: 'ConditionalExpression', replacement: 'true', covered: false },
      { file: 'convex/a.ts', line: 9, mutator: 'EqualityOperator', replacement: 'a !== b', covered: true },
    ]);
  });

  it('rounds a score down to a tenth, so a floor written from it is always met by the same run', () => {
    expect(scoreFloor(2, 1)).toBe(66.6);
    expect(scoreFloor(0, 0)).toBe(100);
    expect(scoreFloor(1, 0)).toBe(100);
    expect(scoreFloor(0, 3)).toBe(0);
  });

  it('normalizes Windows paths, collapses long replacements, and sorts modules by path', () => {
    const long = `a\n${'b'.repeat(200)}`;
    const scores = moduleScoresNow(report({ 'src\\z.ts': [mutant('Survived', 1, 'StringLiteral', long)], 'src/a.ts': [mutant('Killed', 1)] }));
    expect(scores.map((module) => module.file)).toEqual(['src/a.ts', 'src/z.ts']);
    const replacement = defined(itemAt(itemAt(scores, 1).survivors, 0).replacement ?? undefined, 'the replacement');
    expect(replacement).toHaveLength(120);
    expect(replacement.startsWith('a b')).toBe(true);
  });

  it('refuses a report without files, or a module with more mutants than a report may hold', () => {
    expect(() => moduleScoresNow({})).toThrow('"files"');
    expect(() => moduleScoresNow(null)).toThrow('"files"');
    expect(() =>
      moduleScoresNow(report({ 'convex/huge.ts': Array.from({ length: 20_001 }, (_, index) => mutant('Killed', index + 1)) })),
    ).toThrow('more than 20000 mutants');
  });
});

describe('floors', () => {
  const scores = moduleScoresNow(
    report({
      'convex/low.ts': [mutant('Killed', 1), ...Array.from({ length: MAX_SURVIVORS_PER_ISSUE + 5 }, (_, index) => mutant('Survived', index + 2))],
      'convex/high.ts': [mutant('Killed', 1), mutant('Killed', 2)],
    }),
  );

  it('a module below its floor regresses with its surviving mutants, capped, and one at or above it does not', () => {
    const regressions = regressionsBelowFloors(scores, { 'convex/low.ts': 50, 'convex/high.ts': 100 });
    expect(regressions.map(({ file, floor, score }) => ({ file, floor, score }))).toEqual([{ file: 'convex/low.ts', floor: 50, score: 3.2 }]);
    expect(itemAt(regressions, 0).survivors).toHaveLength(MAX_SURVIVORS_PER_ISSUE);
    expect(regressionsBelowFloors(scores, { 'convex/low.ts': 3.2 })).toEqual([]);
    expect(regressionsBelowFloors(scores, {})).toEqual([]);
  });

  it('a run files at most a bounded number of regressions', () => {
    const many = moduleScoresNow(
      report(Object.fromEntries(Array.from({ length: MAX_REGRESSIONS_PER_RUN + 3 }, (_, index) => [`convex/m${index}.ts`, [mutant('Survived', 1)]]))),
    );
    const floors = Object.fromEntries(many.map((module) => [module.file, 10]));
    expect(regressionsBelowFloors(many, floors)).toHaveLength(MAX_REGRESSIONS_PER_RUN);
  });

  it('writing floors only raises them and adds new modules at their score, sorted by path', () => {
    expect(raisedFloors(scores, { 'convex/low.ts': 50, 'convex/high.ts': 90, 'convex/elsewhere.ts': 70 })).toEqual({
      'convex/elsewhere.ts': 70,
      'convex/high.ts': 100,
      'convex/low.ts': 50,
    });
    const written = raisedFloors(scores, {});
    expect(Object.keys(written)).toEqual(['convex/high.ts', 'convex/low.ts']);
    expect(renderFloors(written)).toBe('{\n  "convex/high.ts": 100,\n  "convex/low.ts": 3.2\n}\n');
  });

  it('a floor lowered since master, or removed while its module is still a target, is refused', () => {
    const targets = new Set(['convex/a.ts', 'convex/b.ts', 'convex/c.ts']);
    expect(floorsLoweredSinceMaster({ 'convex/a.ts': 80, 'convex/b.ts': 90 }, { 'convex/a.ts': 80, 'convex/b.ts': 91, 'convex/c.ts': 50 }, targets)).toEqual([
      'convex/b.ts fell from 91 to 90; add the test that kills the surviving mutant instead',
      'convex/c.ts lost its floor of 50 while it is still a mutation target',
    ]);
    expect(floorsLoweredSinceMaster({ 'convex/a.ts': 80 }, { 'convex/a.ts': 80, 'convex/retired.ts': 50 }, targets)).toEqual([]);
    expect(floorsLoweredSinceMaster({ 'convex/a.ts': 80 }, null, targets)).toEqual([]);
  });

  it('refuses a floor outside 0 to 100, or floors that are not an object', () => {
    expect(() => parseFloorsNow({ 'convex/a.ts': 101 })).toThrow('from 0 to 100');
    expect(() => parseFloorsNow({ 'convex/a.ts': -1 })).toThrow('from 0 to 100');
    expect(() => parseFloorsNow({ 'convex/a.ts': '90' })).toThrow('from 0 to 100');
    expect(() => parseFloorsNow([])).toThrow('must be an object');
    expect(parseFloorsNow({ 'convex/a.ts': 0, 'convex/b.ts': 100 })).toEqual({ 'convex/a.ts': 0, 'convex/b.ts': 100 });
  });

  it('the checked-in floors parse, cover exactly the mutation targets, and are no lower than on master', () => {
    const checkedIn: unknown = JSON.parse(readFileSync(join(root, MUTATION_FLOORS_PATH), 'utf8'));
    const floors = parseFloorsNow(checkedIn);
    const targets = new Set(mutationTargets());
    expect(Object.keys(floors).filter((file) => !targets.has(file))).toEqual([]);
    expect([...targets].filter((file) => floors[file] === undefined)).toEqual([]);
    expect(floorsLoweredSinceMaster(floors, floorsOnMaster(), targets)).toEqual([]);
  });
});

describe('fileMutationIssues', () => {
  const scores = moduleScoresNow(
    report({ 'convex/low.ts': [mutant('Killed', 1), mutant('Survived', 7, 'BooleanLiteral', 'false'), mutant('NoCoverage', 8, 'StringLiteral', 'a `b`')] }),
  );
  const regressions = regressionsBelowFloors(scores, { 'convex/low.ts': 90 });
  const regression = itemAt(regressions, 0);
  const runUrl = 'https://github.com/example/meetcal/actions/runs/9';
  const recordingGh = (openIssues: { number: number; body: string }[]) => {
    const calls: string[][] = [];
    const gh: Gh = (args) =>
      Effect.sync(() => {
        calls.push([...args]);
        if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(openIssues);
        if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/example/meetcal/issues/41\n';
        return '';
      });
    return { gh, calls };
  };

  it('opens one labeled issue per regressed module listing each surviving mutant by file, line and mutator', () => {
    const { gh, calls } = recordingGh([]);
    expect(fileMutationIssuesNow(regressions, scores, runUrl, gh)).toEqual([{ kind: 'created', fingerprint: regression.fingerprint, issue: 41 }]);
    expect(itemAt(calls, 0).slice(0, 3)).toEqual(['label', 'create', MUTATION_ISSUE_LABEL]);
    const create = defined(
      calls.find((call) => call[0] === 'issue' && call[1] === 'create'),
      'the issue create call',
    );
    expect(create).toContain(MUTATION_ISSUE_LABEL);
    expect(create).toContain('Mutation score fell below its floor in convex/low.ts');
    const body = itemAt(create, create.indexOf('--body') + 1);
    for (const expected of [
      '`convex/low.ts:7` BooleanLiteral: `false`',
      "`convex/low.ts:8` StringLiteral (no test runs this line): `a 'b'`",
      'Score: 33.3 (floor 90)',
      runUrl,
      'bun scripts/mutation/run.ts --module convex/low.ts',
      fingerprintLine(regression.fingerprint),
    ]) {
      expect(body).toContain(expected);
    }
  });

  it('comments on the open issue for the same module instead of opening another', () => {
    const { gh, calls } = recordingGh([
      { number: 4, body: 'unrelated' },
      { number: 5, body: `older\n${fingerprintLine(regression.fingerprint)}` },
    ]);
    expect(fileMutationIssuesNow(regressions, scores, runUrl, gh)).toEqual([{ kind: 'commented', fingerprint: regression.fingerprint, issue: 5 }]);
    expect(calls.filter((call) => call[0] === 'issue' && call[1] === 'create')).toEqual([]);
    const comment = defined(
      calls.find((call) => call[0] === 'issue' && call[1] === 'comment'),
      'the issue comment call',
    );
    expect(comment.slice(0, 3)).toEqual(['issue', 'comment', '5']);
  });

  it('notes when an issue lists only the first surviving mutants of a module', () => {
    const many = moduleScoresNow(report({ 'convex/many.ts': Array.from({ length: MAX_SURVIVORS_PER_ISSUE + 2 }, (_, index) => mutant('Survived', index + 1)) }));
    const { gh, calls } = recordingGh([]);
    fileMutationIssuesNow(regressionsBelowFloors(many, { 'convex/many.ts': 50 }), many, runUrl, gh);
    const create = defined(
      calls.find((call) => call[0] === 'issue' && call[1] === 'create'),
      'the issue create call',
    );
    expect(itemAt(create, create.indexOf('--body') + 1)).toContain(`first ${MAX_SURVIVORS_PER_ISSUE}; the run's report has all ${MAX_SURVIVORS_PER_ISSUE + 2}`);
  });

  it('refuses an open issue listing that is not a list', () => {
    expect(() => fileMutationIssuesNow(regressions, scores, runUrl, (args) => Effect.succeed(args[1] === 'list' ? '{}' : ''))).toThrow('did not return a list');
  });

  it('a dry run prints each gh call and files nothing', () => {
    const lines: string[] = [];
    const actions = fileMutationIssuesNow(regressions, scores, runUrl, dryRunGh((line) => lines.push(line)));
    expect(actions).toEqual([{ kind: 'created', fingerprint: regression.fingerprint, issue: null }]);
    expect(lines.every((line) => line.startsWith('[dry run] gh '))).toBe(true);
    expect(lines.map((line) => line.split(' ').slice(3, 5).join(' '))).toEqual(['"label" "create"', '"issue" "list"', '"issue" "create"']);
  });

  it('fences a command with more backticks than it holds', () => {
    expect(fenced('echo hi', 'sh')).toBe('```sh\necho hi\n```');
    expect(fenced('a ```` b', '')).toBe('`````\na ```` b\n`````');
  });
});
