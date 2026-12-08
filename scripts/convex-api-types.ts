import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const CONVEX_DIR = 'convex';
export const API_TYPES_PATH = 'convex/_generated/api.d.ts';
const CONVEX_API_TEMPLATE = 'node_modules/convex/dist/cjs/cli/codegen_templates/api.js';

const ENTRY_POINT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.jsx'];
const SKIPPED_DIRECTORIES = ['_generated', 'node_modules'];
const SCHEMA_FILES = ['schema.ts', 'schema.js'];
const HAS_IMPORT_OR_EXPORT = /^\s{0,100}(import|export)/m;

export type ConvexSourceFile = { path: string; text: string };

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const isTypeScript = (path: string) => path.endsWith('.ts') || path.endsWith('.tsx');

export const isConvexModule = ({ path, text }: ConvexSourceFile): boolean => {
  const base = baseName(path);
  if (!ENTRY_POINT_EXTENSIONS.some((extension) => path.endsWith(extension))) return false;
  if (path.split('/').some((segment) => SKIPPED_DIRECTORIES.includes(segment))) return false;
  if (base.startsWith('.') || base.startsWith('#') || SCHEMA_FILES.includes(base)) return false;
  if ((base.match(/\./g) ?? []).length > 1 || path.includes(' ')) return false;
  return !isTypeScript(path) || HAS_IMPORT_OR_EXPORT.test(text);
};

type ConvexNaming = { moduleIdentifier: (path: string) => string; importPath: (path: string) => string };

const isNamingFunction = (value: unknown): value is (path: string) => string => typeof value === 'function';

export const loadConvexNaming = (root: string): ConvexNaming => {
  const template: unknown = createRequire(join(root, 'package.json'))(join(root, CONVEX_API_TEMPLATE));
  if (typeof template !== 'object' || template === null) throw new Error(`${CONVEX_API_TEMPLATE} did not load`);
  const moduleIdentifier = 'moduleIdentifier' in template ? template.moduleIdentifier : undefined;
  const importPath = 'importPath' in template ? template.importPath : undefined;
  if (!isNamingFunction(moduleIdentifier) || !isNamingFunction(importPath)) {
    throw new Error(`${CONVEX_API_TEMPLATE} no longer exports moduleIdentifier and importPath; update this script to the installed Convex`);
  }
  return { moduleIdentifier, importPath };
};

const compareModulePaths = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export const convexModules = (files: readonly ConvexSourceFile[]): string[] =>
  files
    .filter(isConvexModule)
    .map((file) => file.path)
    .sort(compareModulePaths);

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const apiKey = (modulePath: string) => (IDENTIFIER.test(modulePath) ? modulePath : JSON.stringify(modulePath));

const IMPORT_LINE = /^import type \* as [\w$]+ from "\.\.\/[^"]+\.js";$/;
const FULL_API_OPEN = 'declare const fullApi: ApiFromModules<{';
const FULL_API_CLOSE = '}>;';

export const renderApiTypes = (current: string, modules: readonly string[], naming: ConvexNaming): string => {
  const lines = current.split('\n');
  const firstImport = lines.findIndex((line) => IMPORT_LINE.test(line));
  const pastImports = lines.findIndex((line, index) => index > firstImport && !IMPORT_LINE.test(line));
  const apiOpen = lines.indexOf(FULL_API_OPEN);
  const apiClose = lines.indexOf(FULL_API_CLOSE, apiOpen);
  if (firstImport < 0 || pastImports < 0 || apiOpen < pastImports || apiClose < 0) {
    throw new Error(`${API_TYPES_PATH} is not shaped as Convex writes it; regenerate it with bunx convex dev`);
  }
  const imports = modules.map((path) => `import type * as ${naming.moduleIdentifier(path)} from "../${naming.importPath(path)}.js";`);
  const entries = modules.map((path) => `  ${apiKey(naming.importPath(path))}: typeof ${naming.moduleIdentifier(path)};`);
  return [
    ...lines.slice(0, firstImport),
    ...imports,
    ...lines.slice(pastImports, apiOpen + 1),
    ...entries,
    ...lines.slice(apiClose),
  ].join('\n');
};

export const listedModules = (apiTypes: string): string[] =>
  apiTypes
    .split('\n')
    .filter((line) => IMPORT_LINE.test(line))
    .map((line) => line.slice(line.indexOf('"../') + 4, line.lastIndexOf('.js"')));

const walk = (root: string, relative: string): string[] =>
  readdirSync(join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.includes(entry.name) ? [] : walk(root, path);
    return entry.isFile() ? [path] : [];
  });

const stagedConvexPaths = (root: string): string[] =>
  execFileSync('git', ['ls-files', '--cached', '--', CONVEX_DIR], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((path) => path !== '');

const withinConvex = (path: string) => path.slice(CONVEX_DIR.length + 1);

const sourceFiles = (root: string, paths: readonly string[]): ConvexSourceFile[] =>
  paths.map((path) => ({ path: withinConvex(path), text: isTypeScript(path) ? readFileSync(join(root, path), 'utf8') : '' }));

export const repositoryApiTypes = (root: string, from: 'disk' | 'index') => {
  const paths = from === 'index' ? stagedConvexPaths(root) : walk(root, CONVEX_DIR);
  const modules = convexModules(sourceFiles(root, paths));
  const current = readFileSync(join(root, API_TYPES_PATH), 'utf8');
  return { current, expected: renderApiTypes(current, modules, loadConvexNaming(root)) };
};

const describeDrift = (current: string, expected: string): string[] => {
  const listed = new Set(listedModules(current));
  const wanted = new Set(listedModules(expected));
  const missing = [...wanted].filter((path) => !listed.has(path)).map((path) => `  missing ${path}`);
  const extra = [...listed].filter((path) => !wanted.has(path)).map((path) => `  no longer a module: ${path}`);
  return missing.length + extra.length > 0 ? [...missing, ...extra] : ['  same modules, different order or spelling'];
};

const runAsScript = (args: readonly string[]) => {
  const root = process.cwd();
  const write = args.includes('--write');
  const stage = args.includes('--stage');
  const { current, expected } = repositoryApiTypes(root, stage ? 'index' : 'disk');
  if (current === expected) {
    console.log(`${API_TYPES_PATH} lists every Convex module.`);
    return;
  }
  if (!write) {
    console.error(`${API_TYPES_PATH} does not list the Convex modules in ${CONVEX_DIR}/:`);
    for (const line of describeDrift(current, expected)) console.error(line);
    console.error('Run bun scripts/convex-api-types.ts --write to rewrite it.');
    process.exit(1);
  }
  writeFileSync(join(root, API_TYPES_PATH), expected);
  if (stage) execFileSync('git', ['add', '--', API_TYPES_PATH], { cwd: root });
  console.log(`Rewrote ${API_TYPES_PATH} to list the Convex modules${stage ? ' and staged it' : ''}.`);
};

if (process.argv[1]?.endsWith('convex-api-types.ts')) runAsScript(process.argv.slice(2));
