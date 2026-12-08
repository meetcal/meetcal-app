import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  API_TYPES_PATH,
  convexModules,
  isConvexModule,
  listedModules,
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
});
