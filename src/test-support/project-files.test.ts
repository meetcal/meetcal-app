import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI } from '../../scripts/check/plan';
import { readFromProject } from '@/test-support/project-files';

const ROOT = join(__dirname, '..', '..');
const THE_HELPER_AND_ITS_TEST = ['src/test-support/project-files.ts', 'src/test-support/project-files.test.ts'];
const HOW_TO_READ = 'Read it with readFromProject and list it in APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI (scripts/check/plan.ts), or changing it will not run this test';
const TEST_TITLE = /\b(?:it|test|describe)\(\s*(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g;
const READS_FILES = /\b(?:readFileSync|readFile|readdirSync|createReadStream|execFileSync|spawnSync)\b/;
const PATH_IN_A_STRING = /(['"`])(?:[^'"`\s:]*\/)?(?:web|cli)\/[^'"`\s]+\1/;
const FOLDER_IN_A_JOIN = /\b(?:join|resolve)\([^()]*(['"`])(?:web|cli)\1/;
const LOADED_MODULE = /(?:\bfrom|\bimport|\brequire\(|\bimport\()\s*(['"])(?:\.{1,2}\/)+(?:web|cli)\/[^'"]+\1/;

const readsAnotherProject = (source: string) => {
  const code = source.replace(TEST_TITLE, '');
  return LOADED_MODULE.test(code) || (READS_FILES.test(code) && (PATH_IN_A_STRING.test(code) || FOLDER_IN_A_JOIN.test(code)));
};

const isTestCode = (path: string) => /^(?:convex-tests|src\/test-support)\/.*\.tsx?$/.test(path) || /\.test\.tsx?$/.test(path);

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
      .filter(isTestCode);
    const around = tests
      .filter((path) => !THE_HELPER_AND_ITS_TEST.includes(path) && readsAnotherProject(readFileSync(join(ROOT, path), 'utf8')))
      .map((path) => `${path}: ${HOW_TO_READ}`);
    expect(tests.length).toBeGreaterThan(100);
    expect(around).toEqual([]);
  });

  it.each([
    [`readFileSync(join(__dirname, '..', 'cli', 'src', 'main.rs'))`, true],
    [`readFileSync("../../web/vercel.json")`, true],
    [`readFileSync(join(__dirname, 'fixtures', 'web.json'))`, false],
    [`readFileSync(join('web', 'vercel.json'))`, true],
    ["readFileSync(`${ROOT}/cli/src/main.rs`)", true],
    [`readFileSync(ROOT + '/cli/src/main.rs')`, true],
    [`const CLI = join(ROOT, 'cli'); readFileSync(join(CLI, 'src/main.rs'))`, true],
    [`readFileSync(join(ROOT, 'cli', file))`, true],
    [`import divisions from '../../web/src/pages/comp_data/ranking_divisions.json'`, true],
    [`const scores = require('../cli/tests/fixtures/scores.json')`, true],
    [`readFileSync(join(__dirname, 'notes.txt')); open('https://meetcal.app/cli/install')`, false],
    [`readFileSync(join(__dirname, 'notes.txt')); insert({ client: 'cli', createdAt: 1 })`, false],
    [`readFileSync(join(__dirname, 'notes.txt')); readFromProject('cli', 'src/utils/access.rs')`, false],
    ["it('match `cli/src/utils/access.rs`'); readFileSync(join(__dirname, 'notes.txt'))", false],
  ])('recognises %s', (source, expected) => {
    expect(readsAnotherProject(source)).toBe(expected);
  });
});
