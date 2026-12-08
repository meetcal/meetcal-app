import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  API_TYPES_PATH,
  convexModules,
  isConvexModule,
  listedModules,
  parseCatFileBatch,
  loadConvexNaming,
  renderApiTypes,
  repositoryApiTypes,
} from './convex-api-types';

const REPOSITORY_ROOT = join(__dirname, '..');
const naming = loadConvexNaming(REPOSITORY_ROOT);
const committed = readFileSync(join(REPOSITORY_ROOT, API_TYPES_PATH), 'utf8');

const module = (path: string) => ({ path, text: 'export const value = 1;\n' });

describe('Convex API types', () => {
  it('lists exactly the modules in convex/, as Convex would write them', () => {
    const { current, expected } = repositoryApiTypes(REPOSITORY_ROOT, 'disk');
    expect(current).toBe(expected);
  });

  it('counts the files Convex deploys as modules and skips the rest', () => {
    expect(isConvexModule(module('lib/sort.ts'))).toBe(true);
    expect(isConvexModule(module('scrapers/parse/wso/ohio.ts'))).toBe(true);
    expect(isConvexModule(module('schema.ts'))).toBe(false);
    expect(isConvexModule(module('auth.config.ts'))).toBe(false);
    expect(isConvexModule(module('_generated/api.js'))).toBe(false);
    expect(isConvexModule(module('lib/.hidden.ts'))).toBe(false);
    expect(isConvexModule(module('tsconfig.json'))).toBe(false);
    expect(isConvexModule(module('lib/two words.ts'))).toBe(false);
    expect(isConvexModule({ path: 'lib/empty.ts', text: '\n' })).toBe(false);
    expect(isConvexModule(module('lib/_generated/x.ts'))).toBe(true);
    expect(isConvexModule(module('node_modules/x.ts'))).toBe(true);
  });

  it('leaves a non-ASCII identifier key bare, as Prettier writes it', () => {
    const listed = listedModules(committed).map((path) => `${path}.ts`);
    expect(renderApiTypes(committed, [...listed, 'unicodé.ts'].sort(), naming)).toContain('  unicodé: typeof unicodé;');
  });

  it('leaves out a nested component directory, as Convex does', () => {
    expect(convexModules([module('users.ts'), module('widgets/convex.config.ts'), module('widgets/api.ts'), module('widgetsLib.ts')])).toEqual([
      'users.ts',
      'widgetsLib.ts',
    ]);
  });

  it('sorts modules by path, as Convex orders them', () => {
    expect(convexModules([module('views.ts'), module('lib/a.ts'), module('Views2.ts'), module('views/shared.ts')])).toEqual([
      'Views2.ts',
      'lib/a.ts',
      'views.ts',
      'views/shared.ts',
    ]);
  });

  it('adds the modules a split creates and drops the one it removed', () => {
    const listed = listedModules(committed).map((path) => `${path}.ts`);
    const split = [...listed.filter((path) => path !== 'lib/sort.ts'), 'lib/sortKeys.ts', 'lib/sortOrder.ts'].sort();
    const rewritten = renderApiTypes(committed, split, naming);

    expect(rewritten).toContain('import type * as lib_sortKeys from "../lib/sortKeys.js";');
    expect(rewritten).toContain('  "lib/sortOrder": typeof lib_sortOrder;');
    expect(rewritten).not.toContain('lib_sort from');
    expect(listedModules(rewritten)).toEqual(split.map((path) => path.replace(/\.ts$/, '')));
  });

  it('leaves the file unchanged when its modules already match', () => {
    const listed = listedModules(committed).map((path) => `${path}.ts`);
    expect(renderApiTypes(committed, listed, naming)).toBe(committed);
  });

  it('refuses a file that is not shaped as Convex writes it', () => {
    expect(() => renderApiTypes('export {};\n', ['users.ts'], naming)).toThrow(/not shaped as Convex writes it/);
  });

  it('reads the sizes git cat-file --batch prints, whatever the content holds', () => {
    const output = Buffer.from('aaa blob 5\nab\ncd\nbbb blob 0\n\n');
    expect(parseCatFileBatch(output, ['a.ts', 'b.ts'])).toEqual(['ab\ncd', '']);
    expect(() => parseCatFileBatch(Buffer.from(':gone.ts missing\n'), ['gone.ts'])).toThrow(/did not return gone.ts/);
  });
});

describe('Convex API types before a commit', () => {
  let repository: string;

  const run = (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), text);
  };

  beforeEach(() => {
    repository = mkdtempSync(join(tmpdir(), 'convex-api-types-'));
    symlinkSync(join(REPOSITORY_ROOT, 'node_modules'), join(repository, 'node_modules'));
    writeFileSync(join(repository, 'package.json'), '{}');
    run('init', '-q');
    const listed = listedModules(committed).map((path) => `${path}.ts`);
    for (const path of listed) put(`convex/${path}`, 'export const value = 1;\n');
    put(API_TYPES_PATH, committed);
    run('add', '-A', 'convex');
  });

  afterEach(() => rmSync(repository, { recursive: true, force: true }));

  it('judges the staged file, so a fixed copy on disk cannot hide a stale staged one', () => {
    put('convex/lib/sortKeys.ts', 'export const value = 1;\n');
    run('add', 'convex/lib/sortKeys.ts');
    const { expected } = repositoryApiTypes(repository, 'index');
    put(API_TYPES_PATH, expected);

    const staged = repositoryApiTypes(repository, 'index');
    expect(staged.current).toBe(committed);
    expect(listedModules(staged.expected)).toContain('lib/sortKeys');
  });

  it('reads staged modules from the index, so one deleted from disk alone still counts', () => {
    unlinkSync(join(repository, 'convex/lib/sort.ts'));
    const { current, expected } = repositoryApiTypes(repository, 'index');
    expect(expected).toBe(current);
  });

  it('drops a module whose deletion is staged', () => {
    run('rm', '-q', '-f', 'convex/lib/sort.ts');
    const { expected } = repositoryApiTypes(repository, 'index');
    expect(listedModules(expected)).not.toContain('lib/sort');
  });

  const script = join(REPOSITORY_ROOT, 'scripts/convex-api-types.ts');
  const runScript = (env: Record<string, string> = {}) =>
    execFileSync(process.execPath, [script, '--write', '--stage'], { cwd: repository, encoding: 'utf8', env: { ...process.env, ...env } });

  it('writes and stages the module list before a commit', () => {
    put('convex/lib/sortKeys.ts', 'export const value = 1;\n');
    run('add', 'convex/lib/sortKeys.ts');
    runScript();
    expect(listedModules(run('show', `:${API_TYPES_PATH}`))).toContain('lib/sortKeys');
    expect(listedModules(readFileSync(join(repository, API_TYPES_PATH), 'utf8'))).toContain('lib/sortKeys');
  });

  it('refuses to stage into the temporary index a commit of named paths uses', () => {
    put('convex/lib/sortKeys.ts', 'export const value = 1;\n');
    run('add', 'convex/lib/sortKeys.ts');
    const refusal = (() => {
      try {
        const temporaryIndex = join(repository, '.git/next-index-1.lock');
        copyFileSync(join(repository, '.git/index'), temporaryIndex);
        runScript({ GIT_INDEX_FILE: temporaryIndex });
        return '';
      } catch (error: unknown) {
        return typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr) : '';
      }
    })();
    expect(refusal).toContain('A commit of named paths cannot stage it');
    expect(readFileSync(join(repository, API_TYPES_PATH), 'utf8')).toBe(committed);
  });
});
