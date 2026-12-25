import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { convexSources, functionsReferencedIn, publishedModules, registeredDeclarationsOf, type ConvexSource } from '../chaos-coverage';
import { isScannedDoc } from './doc-refs';
import { repositoryFiles } from './repository-files';

const CLIENT_OR_SCRIPT = /^(?:src|scripts|web\/src|cli\/src|crates\/meetcal-wire\/src|plugins)\/.*\.(?:tsx?|rs|swift)$/;
const TEST_CODE = /(?:\.test\.tsx?$|^src\/test-support\/|(?:^|\/)tests\/|^crates\/meetcal-wire\/src\/testing\/|\/(?:tests|properties)\.rs$)/;
const FUNCTION_NAME_IN_PROSE = /\b[a-z][\w/]*:\w+/g;
const INLINE_RUST_TESTS = /^#\[cfg\(test\)\]\n(?:#\[.*\]\n)*(?:pub(?:\([^)]*\))? )?mod \w+ \{[^]*?^\}/gm;
const PREMIUM_FUNCTION_LIST = /\b(?:ENFORCED_FROM_THE_START|(?:PREMIUM|SUBSCRIPTION)_(?:\w+_)?(?:FUNCTIONS|ACTIONS)|premiumFunctions)\b[^=\n]*=\s*(?:new Set\()?&?\[[^\]]*\]/g;

type CallGraph = { calledFromOutside: ReadonlySet<string>; callsMadeBy: ReadonlyMap<string, readonly string[]> };

export const isCaller = (path: string): boolean => CLIENT_OR_SCRIPT.test(path) && !TEST_CODE.test(path);

export const callsIn = (source: string): string[] => functionsReferencedIn(source.replace(INLINE_RUST_TESTS, '').replace(PREMIUM_FUNCTION_LIST, ''));

const callGraph = (sources: readonly ConvexSource[], callers: readonly string[], docs: readonly string[]): CallGraph => {
  const published = publishedModules(sources);
  const calledFromOutside = new Set([...callers.flatMap(callsIn), ...docs.flatMap((doc) => doc.match(FUNCTION_NAME_IN_PROSE) ?? [])]);
  const callsMadeBy = new Map<string, readonly string[]>();
  for (const { module, text } of sources) {
    let outsideDeclarations = text;
    for (const { name, declaration } of registeredDeclarationsOf(text)) {
      callsMadeBy.set(`${published.get(module) ?? module}:${name}`, callsIn(declaration));
      outsideDeclarations = outsideDeclarations.replace(declaration, () => '');
    }
    for (const name of callsIn(outsideDeclarations)) calledFromOutside.add(name);
  }
  return { calledFromOutside, callsMadeBy };
};

export const uncalledFunctions = (sources: readonly ConvexSource[], callers: readonly string[], docs: readonly string[]): string[] => {
  const { calledFromOutside, callsMadeBy } = callGraph(sources, callers, docs);
  const reached = new Set<string>();
  const waiting = [...calledFromOutside];
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (reached.has(name)) continue;
    reached.add(name);
    waiting.push(...(callsMadeBy.get(name) ?? []));
  }
  return [...callsMadeBy.keys()].filter((name) => !reached.has(name)).sort();
};

export const repositoryUncalledFunctions = (root: string): string[] => {
  const files = repositoryFiles(root);
  const textOf = (path: string) => readFileSync(join(root, path), 'utf8');
  return uncalledFunctions(convexSources(root), files.filter(isCaller).map(textOf), files.filter(isScannedDoc).map(textOf));
};

export const undocumentedMigrations = (sources: readonly ConvexSource[], backendDoc: string): string[] => {
  const named = new Set(backendDoc.match(FUNCTION_NAME_IN_PROSE) ?? []);
  return sources
    .filter(({ module }) => module === 'migrations')
    .flatMap(({ text }) => registeredDeclarationsOf(text).map(({ name }) => `migrations:${name}`))
    .filter((name) => !named.has(name));
};

const BACKEND_DOC = 'docs/backend.md';

const runAsScript = () => {
  const uncalled = repositoryUncalledFunctions(process.cwd());
  for (const name of uncalled) {
    console.error(`${name} has no caller in the app, the website, the CLI, Siri, a script or Convex. Delete it, or say in docs/backend.md when to run it by hand.`);
  }
  const undocumented = undocumentedMigrations(convexSources(process.cwd()), readFileSync(join(process.cwd(), BACKEND_DOC), 'utf8'));
  for (const name of undocumented) {
    console.error(`${name} is not named in ${BACKEND_DOC}. Say there when to run it, and for a migration of one run, that it is deleted after it.`);
  }
  if (uncalled.length + undocumented.length > 0) process.exit(1);
  console.log('Every registered Convex function has a caller, or a doc that says when to run it.');
};

if (process.argv[1]?.endsWith('convex-callers.ts')) runAsScript();
