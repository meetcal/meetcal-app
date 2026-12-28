import ts from 'typescript';

import { convexSources, type ConvexSource } from './chaos-coverage';
import { importedModule, moduleId } from './twins/imported-names';

const QUERY_OR_MUTATION = /(?:=|\bdefault)\s*(?:query|mutation|premiumQuery|internalQuery|internalMutation)\s*\(/;
const EFFECT_LIBRARY = /^effect(?:\/|$)/;

export const MODULES_THAT_ALREADY_LOAD_EFFECT: readonly string[] = [
  'apiTokens',
  'deviceLogin',
  'entitlements',
  'meetSubmissions',
  'resultDateChecks',
  'resultMatches',
  'schedulePublications',
  'unresolvedResults',
  'views',
  'views/builders',
  'views/meetIndex',
  'views/rebuild',
  'views/refresh',
  'views/searchDirectory',
];

const isTypeOnly = (statement: ts.ImportDeclaration | ts.ExportDeclaration): boolean => {
  if (ts.isExportDeclaration(statement)) return statement.isTypeOnly;
  const clause = statement.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  return !clause.name && bindings !== undefined && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
};

type Loaded = { from: string; passedOn: boolean };

const loadedBy = ({ module, text }: ConvexSource): Loaded[] => {
  const path = `convex/${module}.ts`;
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest).statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const from = statement.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from) || isTypeOnly(statement)) return [];
    return [{ from: importedModule(from.text, path), passedOn: ts.isExportDeclaration(statement) }];
  });
};

type Loads = ReadonlyMap<string, readonly Loaded[]>;

const modulesThatAnswer = (sources: readonly ConvexSource[], loads: Loads): string[] => {
  const answering = new Set(sources.filter(({ text }) => QUERY_OR_MUTATION.test(text)).map(({ module }) => `convex/${module}`));
  const passesOneOn = (module: string) => (loads.get(module) ?? []).some(({ from, passedOn }) => passedOn && answering.has(from));
  for (let size = -1; size !== answering.size; ) {
    size = answering.size;
    for (const module of loads.keys()) if (passesOneOn(module)) answering.add(module);
  }
  return [...answering].map((module) => module.replace(/^convex\//, '')).sort();
};

const pathToEffect = (start: string, loads: Loads): string[] | null => {
  const cameFrom = new Map<string, string | null>([[start, null]]);
  for (const module of cameFrom.keys()) {
    for (const { from: loaded } of loads.get(module) ?? []) {
      if (cameFrom.has(loaded)) continue;
      cameFrom.set(loaded, module);
      if (!EFFECT_LIBRARY.test(loaded)) continue;
      const path: string[] = [];
      for (let step: string | null | undefined = loaded; step; step = cameFrom.get(step)) path.unshift(step);
      return path;
    }
  }
  return null;
};

export const convexEffectProblems = (sources: readonly ConvexSource[], allowed: readonly string[]): string[] => {
  const loads: Loads = new Map(sources.map((source) => [moduleId(`convex/${source.module}.ts`), loadedBy(source)]));
  const answering = modulesThatAnswer(sources, loads);
  const added = answering.flatMap((module) => {
    const path = allowed.includes(module) ? null : pathToEffect(`convex/${module}`, loads);
    return path ? [`convex/${module}.ts has queries or mutations and now loads Effect (${path.join(' > ')}), which slows every one of them. Keep it plain, or move what needs Effect to a file without them: docs/effect.md says why.`] : [];
  });
  const stale = allowed
    .filter((module) => !answering.includes(module) || pathToEffect(`convex/${module}`, loads) === null)
    .map((module) => `convex/${module}.ts no longer loads Effect beside a query or mutation: remove it from MODULES_THAT_ALREADY_LOAD_EFFECT in scripts/convex-effect-modules.ts.`);
  return [...added, ...stale];
};

const runAsScript = () => {
  const problems = convexEffectProblems(convexSources(process.cwd()), MODULES_THAT_ALREADY_LOAD_EFFECT);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log('No more Convex queries or mutations load Effect.');
};

if (process.argv[1]?.endsWith('convex-effect-modules.ts')) runAsScript();
