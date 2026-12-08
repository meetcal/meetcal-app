import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';

const CONVEX_DIR = 'convex';
export const API_TYPES_PATH = 'convex/_generated/api.d.ts';
const CONVEX_API_TEMPLATE = 'node_modules/convex/dist/cjs/cli/codegen_templates/api.js';
export const MAX_CONVEX_FILES = 2_000;

const ENTRY_POINT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.jsx'];
const GENERATED_DIR = '_generated/';
const COMPONENT_DEFINITION = 'convex.config.ts';
const SCHEMA_FILES = ['schema.ts', 'schema.js'];
const HAS_IMPORT_OR_EXPORT = /^\s{0,100}(import|export)/m;

export type ConvexSourceFile = { path: string; text: string };

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const directoryOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));

const isTypeScript = (path: string) => path.endsWith('.ts') || path.endsWith('.tsx');

const ancestorDirectories = (path: string): string[] => {
  const segments = directoryOf(path).split('/').filter(Boolean);
  return segments.map((_, index) => segments.slice(0, index + 1).join('/'));
};

export const isConvexModule = ({ path, text }: ConvexSourceFile): boolean => {
  const base = baseName(path);
  if (!ENTRY_POINT_EXTENSIONS.some((extension) => path.endsWith(extension))) return false;
  if (path.startsWith(GENERATED_DIR)) return false;
  if (base.startsWith('.') || base.startsWith('#') || SCHEMA_FILES.includes(base)) return false;
  if ((base.match(/\./g) ?? []).length > 1 || path.includes(' ')) return false;
  return !isTypeScript(path) || HAS_IMPORT_OR_EXPORT.test(text);
};

const compareModulePaths = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export const convexModuleFiles = (files: readonly ConvexSourceFile[]): ConvexSourceFile[] => {
  const components = new Set(files.filter((file) => baseName(file.path) === COMPONENT_DEFINITION).map((file) => directoryOf(file.path)));
  return files
    .filter((file) => !ancestorDirectories(file.path).some((directory) => components.has(directory)))
    .filter(isConvexModule)
    .sort((left, right) => compareModulePaths(left.path, right.path));
};

export const convexModules = (files: readonly ConvexSourceFile[]): string[] => convexModuleFiles(files).map((file) => file.path);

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

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u;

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

const withinConvex = (path: string) => path.slice(CONVEX_DIR.length + 1);

const boundedFileCount = (count: number) => {
  if (count > MAX_CONVEX_FILES) throw new Error(`More than ${MAX_CONVEX_FILES} files under ${CONVEX_DIR}/`);
};

const diskPaths = (root: string): string[] => {
  const found: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) found.push(path);
      boundedFileCount(found.length);
    }
  };
  walk(CONVEX_DIR);
  return found;
};

const textOf = (root: string, path: string) => (isTypeScript(path) ? readFileSync(join(root, path), 'utf8') : '');

export const diskConvexModuleFiles = (root: string): ConvexSourceFile[] =>
  convexModuleFiles(diskPaths(root).map((path) => ({ path: withinConvex(path), text: textOf(root, path) }))).map((file) => ({
    path: `${CONVEX_DIR}/${file.path}`,
    text: file.text,
  }));

const git = (root: string, args: readonly string[], input?: string): Buffer =>
  execFileSync('git', [...args], { cwd: root, input, maxBuffer: 256 * 1024 * 1024 });

export const parseCatFileBatch = (output: Buffer, paths: readonly string[]): string[] => {
  const texts: string[] = [];
  let offset = 0;
  for (const path of paths) {
    const headerEnd = output.indexOf(0x0a, offset);
    const header = output.subarray(offset, headerEnd).toString('utf8');
    const size = Number(header.split(' ')[2]);
    if (headerEnd < 0 || !Number.isInteger(size)) throw new Error(`git cat-file did not return ${path}: ${header}`);
    texts.push(output.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8'));
    offset = headerEnd + 1 + size + 1;
  }
  return texts;
};

const stagedTexts = (root: string, paths: readonly string[]): string[] =>
  paths.length === 0 ? [] : parseCatFileBatch(git(root, ['cat-file', '--batch'], paths.map((path) => `:${path}\n`).join('')), paths);

const stagedFiles = (root: string): ConvexSourceFile[] => {
  const paths = git(root, ['ls-files', '-z', '--cached', '--', CONVEX_DIR])
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '');
  boundedFileCount(paths.length);
  const typeScript = paths.filter(isTypeScript);
  const contents = stagedTexts(root, typeScript);
  const texts = new Map(typeScript.map((path, index) => [path, contents[index] ?? '']));
  return paths.map((path) => ({ path: withinConvex(path), text: texts.get(path) ?? '' }));
};

export const repositoryApiTypes = (root: string, from: 'disk' | 'index') => {
  if (from === 'index') {
    const current = stagedTexts(root, [API_TYPES_PATH])[0] ?? '';
    return { current, expected: renderApiTypes(current, convexModules(stagedFiles(root)), loadConvexNaming(root)) };
  }
  const current = readFileSync(join(root, API_TYPES_PATH), 'utf8');
  const modules = diskConvexModuleFiles(root).map((file) => withinConvex(file.path));
  return { current, expected: renderApiTypes(current, modules, loadConvexNaming(root)) };
};

const describeDrift = (current: string, expected: string): string[] => {
  const listed = new Set(listedModules(current));
  const wanted = new Set(listedModules(expected));
  const missing = [...wanted].filter((path) => !listed.has(path)).map((path) => `  missing ${path}`);
  const extra = [...listed].filter((path) => !wanted.has(path)).map((path) => `  no longer a module: ${path}`);
  return missing.length + extra.length > 0 ? [...missing, ...extra] : ['  same modules, different order or spelling'];
};

const isPartialCommitIndex = (indexFile: string | undefined) => indexFile !== undefined && basename(indexFile) !== 'index';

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
  if (stage && isPartialCommitIndex(process.env.GIT_INDEX_FILE)) {
    console.error(`${API_TYPES_PATH} does not list the Convex modules this commit stages:`);
    for (const line of describeDrift(current, expected)) console.error(line);
    console.error('A commit of named paths cannot stage it; run bun scripts/convex-api-types.ts --write, stage it, and commit again.');
    process.exit(1);
  }
  writeFileSync(join(root, API_TYPES_PATH), expected);
  if (stage) git(root, ['add', '--', API_TYPES_PATH]);
  console.log(`Rewrote ${API_TYPES_PATH} to list the Convex modules${stage ? ' and staged it' : ''}.`);
};

if (process.argv[1]?.endsWith('convex-api-types.ts')) runAsScript(process.argv.slice(2));
