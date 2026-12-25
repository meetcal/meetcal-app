import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { budgetProblem, DUPLICATE_BUDGETS_PATH, filesInScope, measureDuplication, parseBudgets, type DuplicateScope } from './duplicates';

const JSCPD_TIMEOUT_MS = 60_000;
const NO_DUPLICATES = { source: 0, native: 0, tests: 0 };

const lines = (count: number, line: (index: number) => string) => Array.from({ length: count }, (_, index) => line(index)).join('\n');

const TYPESCRIPT = `export function summarize(rows: number[]) {\n${lines(14, (i) => `  const value${i} = rows[${i}] ?? ${i} * 2;`)}\n  return rows.length;\n}\n`;
const SHORT_TABLE = `export const TABLE = [\n${lines(3, (row) => lines(10, (i) => `{ id: ${row * 10 + i}, name: 'Row' },`).replaceAll('\n', ' '))}\n];\n`;
const SWIFT = `func summarize(rows: [Int]) -> Int {\n${lines(14, (i) => `  let value${i} = rows.count > ${i} ? rows[${i}] : ${i} * 2`)}\n  return rows.count\n}\n`;
const RUST = `pub fn summarize(rows: &[i64]) -> usize {\n${lines(14, (i) => `    let value${i} = rows.get(${i}).copied().unwrap_or(${i} * 2);`)}\n    rows.len()\n}\n`;

const withRepository = async <T>(files: Readonly<Record<string, string>>, measure: (root: string) => Promise<T>): Promise<T> => {
  const root = mkdtempSync(join(tmpdir(), 'meetcal-duplicates-test-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), source);
    }
    return await measure(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const problemsIn = (files: Readonly<Record<string, string>>) =>
  withRepository(files, async (root) => (await measureDuplication(root)).flatMap((duplication) => budgetProblem(duplication, NO_DUPLICATES) ?? []));

describe('measureDuplication', () => {
  it.each<[string, DuplicateScope, string, string, string]>([
    ['a block pasted in the app', 'source', 'src/lib/one.ts', 'src/lib/two.ts', TYPESCRIPT],
    ['a helper pasted into a screen', 'source', 'src/lib/one.ts', 'src/app/two.tsx', TYPESCRIPT],
    ['a table of a few long lines', 'source', 'src/lib/one.ts', 'src/lib/two.ts', SHORT_TABLE],
    ['a block that crosses the website and the CLI', 'source', 'web/src/one.rs', 'cli/src/two.rs', RUST],
    ['a block that crosses the shared crate and the CLI', 'source', 'crates/meetcal-wire/src/one.rs', 'cli/src/two.rs', RUST],
    ['a Swift function pasted in the plugins', 'native', 'plugins/ios-app-intents/One.swift', 'targets/SavedWidget/Two.swift', SWIFT],
    ['a pasted test helper', 'tests', 'src/lib/one.test.ts', 'convex-tests/two.test.ts', TYPESCRIPT],
  ])('fails %s', async (_name, scope, first, second, source) => {
    const problems = await problemsIn({ [first]: source, [second]: source });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${scope}: \\d+ duplicated lines, above the budget of 0`));
    expect(problems[0]).toContain(first);
    expect(problems[0]).toContain(second);
  }, JSCPD_TIMEOUT_MS);

  it('passes code with no copies, and keeps a test apart from the source it repeats', async () => {
    expect(await problemsIn({ 'src/lib/one.ts': TYPESCRIPT, 'src/lib/one.test.ts': TYPESCRIPT })).toEqual([]);
  }, JSCPD_TIMEOUT_MS);
});

describe('budgetProblem', () => {
  it('asks for a lower budget when copies are gone, with the number to write', () => {
    const problem = budgetProblem({ scope: 'native', duplicatedLines: 12, clones: [] }, { ...NO_DUPLICATES, native: 30 });
    expect(problem).toBe(`native: 12 duplicated lines, below the budget of 30. Keep the improvement: set "native" to 12 in ${DUPLICATE_BUDGETS_PATH}.`);
  });

  it('passes at the budget', () => {
    expect(budgetProblem({ scope: 'tests', duplicatedLines: 5, clones: [] }, { ...NO_DUPLICATES, tests: 5 })).toBeNull();
  });
});

describe('the budgets', () => {
  it('give every scope a whole number of lines', () => {
    expect(Object.keys(parseBudgets(readFileSync(resolve(__dirname, '..', '..', DUPLICATE_BUDGETS_PATH), 'utf8')))).toEqual(['source', 'native', 'tests']);
  });

  it.each(['{}', '{"source":1,"native":1}', '{"source":-1,"native":1,"tests":1}', '{"source":"1","native":1,"tests":1}'])('refuse %s', (source) => {
    expect(() => parseBudgets(source)).toThrow(DUPLICATE_BUDGETS_PATH);
  });
});

describe('filesInScope', () => {
  it('reads tests, fixtures and generated files only where they belong', () => {
    const paths = ['src/a.ts', 'src/a.test.ts', 'src/test-support/b.ts', 'convex/_generated/api.d.ts', 'web/tests/x.rs', 'cli/tests/fixtures/scores.json', 'plugins/a.swift', 'plugins/a.js', 'widget/java/B.kt'];
    expect(filesInScope('source', paths)).toEqual(['src/a.ts']);
    expect(filesInScope('native', paths)).toEqual(['plugins/a.swift', 'widget/java/B.kt']);
    expect(filesInScope('tests', paths)).toEqual(['src/a.test.ts', 'src/test-support/b.ts', 'web/tests/x.rs']);
  });
});
