import ts from 'typescript';

import { convexSources, type ConvexSource } from './chaos-coverage';
import { importedModule, moduleId } from './twins/imported-names';

const QUERY_OR_MUTATION = /^export const [A-Za-z_$][\w$]*\s*=\s*(?:query|mutation|premiumQuery|internalQuery|internalMutation)\s*\(/m;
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

const loadedBy = ({ module, text }: ConvexSource): string[] => {
  const path = `convex/${module}.ts`;
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest).statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const from = statement.moduleSpecifier;
    return from && ts.isStringLiteral(from) && !isTypeOnly(statement) ? [importedModule(from.text, path)] : [];
  });
};

type Loads = ReadonlyMap<string, readonly string[]>;

const pathToEffect = (start: string, loads: Loads): string[] | null => {
  const cameFrom = new Map<string, string | null>([[start, null]]);
  for (const module of cameFrom.keys()) {
    for (const loaded of loads.get(module) ?? []) {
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
  const answering = sources.filter(({ text }) => QUERY_OR_MUTATION.test(text)).map(({ module }) => module);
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
