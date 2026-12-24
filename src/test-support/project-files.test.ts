import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI } from '../../scripts/check/plan';
import { readFromProject } from '@/test-support/project-files';

const ROOT = join(__dirname, '..', '..');
const THE_HELPER_AND_ITS_TEST = ['src/test-support/project-files.ts', 'src/test-support/project-files.test.ts'];
const READS_FILES = /\b(?:readFileSync|readFile|readdirSync|createReadStream)\b/;
const WHOLE_PATH = /[(,]\s*(['"`])(?:\.{1,2}\/)*(?:web|cli)\/[^'"`\s]+\1/;
const PATH_SEGMENT = /(?:,|\b(?:join|resolve)\()\s*(['"`])(?:web|cli)\1\s*,\s*['"`]/;

const readsAnotherProject = (source: string) => READS_FILES.test(source) && (WHOLE_PATH.test(source) || PATH_SEGMENT.test(source));

describe('readFromProject', () => {
  it('reads every file the gate plan lists', () => {
    for (const file of APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI) {
      const [project, ...path] = file.split('/');
      if (project !== 'web' && project !== 'cli') throw new Error(`${file} is in neither web/ nor cli/`);
      expect(readFromProject(project, path.join('/'))).not.toBe('');
    }
  });

  it('refuses a file whose change would not run the test, naming the list to add it to', () => {
    expect(() => readFromProject('cli', 'Cargo.toml')).toThrow(/^Add cli\/Cargo\.toml to APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI/);
  });

  it('is how every app and Convex test reads the website and the CLI', () => {
    const tests = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'convex-tests'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((path) => (path.startsWith('convex-tests/') ? path.endsWith('.ts') : /\.test\.tsx?$/.test(path)));
    const around = tests.filter((path) => !THE_HELPER_AND_ITS_TEST.includes(path) && readsAnotherProject(readFileSync(join(ROOT, path), 'utf8')));
    expect(tests.length).toBeGreaterThan(100);
    expect(around).toEqual([]);
  });

  it.each([
    [`readFileSync(join(__dirname, '..', 'cli', 'src', 'main.rs'))`, true],
    [`readFileSync("../../web/vercel.json")`, true],
    [`readFileSync(join(__dirname, 'fixtures', 'web.json'))`, false],
    [`readFileSync(join('web', 'vercel.json'))`, true],
    [`readFileSync(join(__dirname, 'notes.txt')); insert({ client: 'cli', createdAt: 1 })`, false],
    [`readFileSync(join(__dirname, 'notes.txt')); readFromProject('cli', 'src/utils/access.rs')`, false],
    ["it('match `cli/src/utils/access.rs`'); readFileSync(join(__dirname, 'notes.txt'))", false],
  ])('recognises %s', (source, expected) => {
    expect(readsAnotherProject(source)).toBe(expected);
  });
});
