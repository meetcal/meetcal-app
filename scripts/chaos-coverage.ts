import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { diskConvexModuleFiles } from './convex-api-types';

export const CONVEX_DIR = 'convex';
export const CHAOS_DIR = 'convex-tests/chaos';
export const CHAOS_WORLD_PATH = `${CHAOS_DIR}/world.ts`;
export const CHAOS_COVERAGE_EXEMPTIONS_PATH = 'scripts/chaos-coverage-exemptions.json';
export const CHAOS_SUITE = /\.chaos\.integration\.test\.ts$/;
export const CHAOS_COVERAGE_BACKLOG_REASON = 'No chaos suite drives it yet';
export const MAX_CHAOS_SOURCES = 200;

const MUTATION_EXPORT = /^export const ([A-Za-z_$][\w$]*)\s*=\s*(?:internalMutation|mutation)\s*\(/gm;
const REGISTERED_EXPORT =
  /^export const ([A-Za-z_$][\w$]*)\s*=\s*(?:query|mutation|action|internalQuery|internalMutation|internalAction|premiumQuery|regionalRecordsAction)\s*\((?:.*;$|[^]*?\n\S.*$)/gm;
const MODULE_REEXPORT = /^export \* from ['"]\.\/([\w/.-]+?)(?:\.ts)?['"];?$/gm;
const FUNCTION_REFERENCE = /\b(?:api|internal)((?:\s*\.\s*[A-Za-z_$][\w$]*)+)/g;
const QUOTED_FUNCTION_NAME = /['"`]([\w/]+:[A-Za-z_$][\w$]*)['"`]/g;

export type ConvexSource = { module: string; text: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const listFiles = (root: string, dir: string, keep: (path: string) => boolean, limit: number, skip: ReadonlySet<string> = new Set()): string[] => {
  const found: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(join(root, current)).sort()) {
      if (skip.has(entry)) continue;
      const path = `${current}/${entry}`;
      if (statSync(join(root, path)).isDirectory()) walk(path);
      else if (keep(path)) found.push(path);
      if (found.length > limit) throw new Error(`More than ${limit} files under ${dir}`);
    }
  };
  walk(dir);
  return found;
};

export const convexSources = (root: string): ConvexSource[] =>
  diskConvexModuleFiles(root)
    .filter((file) => file.path.endsWith('.ts'))
    .map((file) => ({ module: relative(CONVEX_DIR, file.path).replace(/\.ts$/, ''), text: file.text }));

const reexportedModules = (source: ConvexSource): string[] => {
  const dir = source.module.includes('/') ? source.module.slice(0, source.module.lastIndexOf('/') + 1) : '';
  return [...source.text.matchAll(MODULE_REEXPORT)].map(([, target]) => `${dir}${target}`);
};

export const publishedModules = (sources: readonly ConvexSource[]): ReadonlyMap<string, string> => {
  const publishedAs = new Map<string, string>();
  for (const source of sources) {
    for (const target of reexportedModules(source)) publishedAs.set(target, publishedAs.get(source.module) ?? source.module);
  }
  return publishedAs;
};

export const mutationsOf = (sources: readonly ConvexSource[]): string[] => {
  const published = publishedModules(sources);
  const names = new Set<string>();
  for (const { module, text } of sources) {
    for (const [, name] of text.matchAll(MUTATION_EXPORT)) names.add(`${published.get(module) ?? module}:${name}`);
  }
  return [...names].sort();
};

export const registeredDeclarationsOf = (text: string): { name: string; declaration: string }[] =>
  [...text.matchAll(REGISTERED_EXPORT)].map(([declaration, name = '']) => ({ name, declaration }));

export const functionsReferencedIn = (source: string): string[] => {
  const found = new Set<string>();
  for (const match of source.matchAll(FUNCTION_REFERENCE)) {
    const segments = (match[1] ?? '').split('.').map((segment) => segment.trim()).filter(Boolean);
    for (let end = 2; end <= segments.length; end += 1) {
      found.add(`${segments.slice(0, end - 1).join('/')}:${segments[end - 1]}`);
    }
  }
  for (const [, name] of source.matchAll(QUOTED_FUNCTION_NAME)) if (name) found.add(name);
  return [...found].sort();
};

export const chaosSourcePaths = (root: string): string[] => {
  const suites = listFiles(root, CHAOS_DIR, (path) => CHAOS_SUITE.test(path), MAX_CHAOS_SOURCES);
  return [CHAOS_WORLD_PATH, ...suites];
};

export const reachedByChaosSuites = (root: string): Set<string> =>
  new Set(chaosSourcePaths(root).flatMap((path) => functionsReferencedIn(readFileSync(join(root, path), 'utf8'))));

export const exemptionsOf = (text: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`${CHAOS_COVERAGE_EXEMPTIONS_PATH} must be an object of mutation names and reasons`);
  return Object.fromEntries(Object.entries(parsed).map(([name, reason]) => [name, typeof reason === 'string' ? reason : '']));
};

export const chaosCoverageProblems = (
  mutations: readonly string[],
  reached: ReadonlySet<string>,
  exemptions: Readonly<Record<string, string>>,
): string[] => {
  const known = new Set(mutations);
  const problems: string[] = [];
  for (const name of mutations) {
    const exempt = Object.hasOwn(exemptions, name);
    if (!reached.has(name) && !exempt) {
      problems.push(`${name} is a mutation no chaos suite reaches: drive it from a ${CHAOS_DIR}/*.chaos.integration.test.ts suite, or list it in ${CHAOS_COVERAGE_EXEMPTIONS_PATH} with a reason`);
    }
    if (reached.has(name) && exempt) problems.push(`${name} is reached by a chaos suite now: remove it from ${CHAOS_COVERAGE_EXEMPTIONS_PATH}`);
  }
  for (const [name, reason] of Object.entries(exemptions)) {
    if (!known.has(name)) problems.push(`${name} is no longer a mutation: remove it from ${CHAOS_COVERAGE_EXEMPTIONS_PATH}`);
    if (reason.trim() === '') problems.push(`${name} needs a reason in ${CHAOS_COVERAGE_EXEMPTIONS_PATH}`);
  }
  return problems;
};

export const repositoryChaosCoverageProblems = (root: string): string[] =>
  chaosCoverageProblems(
    mutationsOf(convexSources(root)),
    reachedByChaosSuites(root),
    exemptionsOf(readFileSync(join(root, CHAOS_COVERAGE_EXEMPTIONS_PATH), 'utf8')),
  );

export const backlogExemptions = (root: string): Record<string, string> => {
  const reached = reachedByChaosSuites(root);
  return Object.fromEntries(mutationsOf(convexSources(root)).filter((name) => !reached.has(name)).map((name) => [name, CHAOS_COVERAGE_BACKLOG_REASON]));
};

const runAsScript = () => {
  const problems = repositoryChaosCoverageProblems(process.cwd());
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log('Every mutation is driven by a chaos suite or listed with a reason.');
};

if (process.argv[1]?.endsWith('chaos-coverage.ts')) runAsScript();
