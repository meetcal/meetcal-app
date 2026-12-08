import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';

const PROJECTS = ['web', 'cli'] as const;
type Project = '' | (typeof PROJECTS)[number];

const AGENT_GUIDES = new Set(['AGENTS.md', 'web/AGENTS.md', 'cli/AGENTS.md', 'README.md', 'cli/README.md']);
const DOC_FOLDERS = /^(?:(?:web\/|cli\/)?docs|\.codex\/skills)\/.+\.md$/;
const VENDORED_SKILLS = ['.codex/skills/grilling/', '.codex/skills/grill-me/'];

const BUILT_OR_OUTSIDE_THE_REPOSITORY = new Set([
  'ios',
  'android',
  'dist',
  'target',
  'node_modules',
  'coverage',
  'reports',
  'snippets',
  '.expo',
  '.entire',
  '.mutation',
  '.stryker-tmp',
]);
const FILE_EXTENSION = /\.(?:[cm]?[jt]sx?|json|md|rs|swift|toml|ya?ml|sh|html|css|txt|lock|kt|gradle|plist|patch)$/;
const PATH_CHARACTERS = /^[\w./@%*+-]+$/;
const DOMAIN = /^[\w-]+\.(?:com|app|cloud|site|io|org|net|dev)\b/;
const PLACEHOLDER = /[<>…{}]|X\.Y\.Z/;
const NAME_CHARACTERS = /^[\w:.*-]+$/;
const CONVEX_FUNCTION = /^([a-z][A-Za-z0-9]*(?:\/[a-z][A-Za-z0-9]*)*):([A-Za-z_]\w*|\*)$/;
const CONVEX_RUNNERS = new Set(['npx convex run', 'bunx convex run']);
const SCRIPT_RUNNERS = new Set(['bun run', 'npm run']);
const MISE_TASK_HEADER = /^\[tasks\.(?:"([^"]+)"|([\w:-]+))\]/gm;
const EXPORTED_DECLARATION = /^export (?:async )?(?:const|let|function) ([A-Za-z_$][\w$]*)/gm;
const EXPORTED_LIST = /^export \{([^}]+)\}/gm;
const EXPORT_ALL = /^export \* from ['"]\.\/([\w/.-]+?)(?:\.ts)?['"];?$/gm;
const FENCE = /^\s*(?:```|~~~)/;
const INLINE_CODE = /`([^`]+)`/g;

export type DocIndex = {
  files: ReadonlySet<string>;
  directories: ReadonlySet<string>;
  miseTasks: Readonly<Record<Project, ReadonlySet<string>>>;
  packageScripts: Readonly<Record<Project, ReadonlySet<string>>>;
  convexModule: (module: string) => string | null;
};

type CodeSpan = { line: number; token: string };

export const inlineCodeSpans = (markdown: string): CodeSpan[] => {
  const spans: CodeSpan[] = [];
  let fenced = false;
  markdown.split('\n').forEach((text, index) => {
    if (FENCE.test(text)) fenced = !fenced;
    else if (!fenced) for (const [, token] of text.matchAll(INLINE_CODE)) if (token?.trim()) spans.push({ line: index + 1, token: token.trim() });
  });
  return spans;
};

export const isScannedDoc = (path: string): boolean =>
  !VENDORED_SKILLS.some((prefix) => path.startsWith(prefix)) && (AGENT_GUIDES.has(path) || DOC_FOLDERS.test(path));

const projectOf = (doc: string): Project => PROJECTS.find((project) => doc.startsWith(`${project}/`)) ?? '';

const escaped = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

const globPattern = (glob: string, star: string) => new RegExp(`^${glob.split('*').map(escaped).join(star)}$`);

const someMatch = (pattern: RegExp, names: Iterable<string>) => {
  for (const name of names) if (pattern.test(name)) return true;
  return false;
};

const baseFolders = (doc: string): string[] => {
  const project = projectOf(doc);
  const folder = dirname(doc);
  return [...new Set(['', project ? `${project}/` : '', folder === '.' ? '' : `${folder}/`])];
};

const existsUnder = (base: string, path: string, index: DocIndex): boolean => {
  const full = posix.normalize(`${base}${path}`).replace(/\/$/, '');
  if (full.startsWith('../')) return false;
  if (full.includes('*')) return someMatch(globPattern(full, '[^/]*'), index.files) || someMatch(globPattern(full, '[^/]*'), index.directories);
  return index.files.has(full) || index.directories.has(full);
};

const isRootEntry = (segment: string, doc: string, index: DocIndex) =>
  baseFolders(doc).some((base) => index.directories.has(`${base}${segment}`) || index.files.has(`${base}${segment}`));

const looksLikePath = (word: string) =>
  word.includes('/') && PATH_CHARACTERS.test(word) && !PLACEHOLDER.test(word) && !word.startsWith('/') && !DOMAIN.test(word);

export const pathProblem = (doc: string, word: string, index: DocIndex, inCommand: boolean): string | null => {
  if (!looksLikePath(word) || word.split('/').some((segment) => BUILT_OR_OUTSIDE_THE_REPOSITORY.has(segment))) return null;
  if (baseFolders(doc).some((base) => existsUnder(base, word, index))) return null;
  const first = word.replace(/^(?:\.\.\/)+/, '').split('/')[0] ?? '';
  if (word.startsWith('../') || isRootEntry(first, doc, index)) return `\`${word}\` names a path that does not exist`;
  if (inCommand || word.includes('*') || !FILE_EXTENSION.test(word)) return null;
  if (someMatch(new RegExp(`/${escaped(word)}$`), index.files)) return null;
  return `\`${word}\` names a file no path in the repository ends with`;
};

const exportedNames = (module: string, index: DocIndex, seen: Set<string> = new Set()): Set<string> => {
  const source = index.convexModule(module);
  const names = new Set<string>();
  if (source === null || seen.has(module)) return names;
  seen.add(module);
  for (const [, name] of source.matchAll(EXPORTED_DECLARATION)) if (name) names.add(name);
  for (const [, list] of source.matchAll(EXPORTED_LIST)) {
    for (const entry of (list ?? '').split(',')) {
      const exported = entry.trim().split(/\s+as\s+/).at(-1);
      if (exported) names.add(exported);
    }
  }
  const folder = module.includes('/') ? module.slice(0, module.lastIndexOf('/') + 1) : '';
  for (const [, target] of source.matchAll(EXPORT_ALL)) {
    for (const name of exportedNames(posix.normalize(`${folder}${target}`), index, seen)) names.add(name);
  }
  return names;
};

export const convexFunctionProblem = (token: string, index: DocIndex): string | null => {
  const [, module, name] = CONVEX_FUNCTION.exec(token) ?? [];
  if (!module || !name) return null;
  if (index.convexModule(module) === null) return `\`${token}\` names a Convex module that does not exist (convex/${module}.ts)`;
  if (name === '*' || exportedNames(module, index).has(name)) return null;
  return `\`${token}\` names a function convex/${module}.ts does not export`;
};

const isScriptOrTaskName = (token: string, index: DocIndex) =>
  [...Object.values(index.packageScripts), ...Object.values(index.miseTasks)].some((names) => names.has(token));

const taskProblem = (doc: string, task: string, index: DocIndex): string | null => {
  if (!NAME_CHARACTERS.test(task)) return null;
  const project = projectOf(doc);
  const known = project === '' ? Object.values(index.miseTasks) : [index.miseTasks[project], index.miseTasks['']];
  const pattern = globPattern(task, '.*');
  return known.some((tasks) => someMatch(pattern, tasks)) ? null : `\`mise run ${task}\` names a task no mise.toml defines`;
};

const scriptProblem = (doc: string, script: string, index: DocIndex): string | null => {
  const names = script.split('|');
  if (!names.every((name) => NAME_CHARACTERS.test(name))) return null;
  const project = projectOf(doc);
  const missing = names.find((name) => !index.packageScripts[project].has(name) && !index.packageScripts[''].has(name));
  return missing === undefined ? null : `\`run ${missing}\` names a script no package.json defines`;
};

const isConvexFunctionName = (word: string, index: DocIndex) => CONVEX_FUNCTION.test(word) && !isScriptOrTaskName(word, index);

const wordProblem = (doc: string, words: readonly string[], at: number, index: DocIndex): string | null => {
  const word = words[at] ?? '';
  const before = (count: number) => words.slice(Math.max(0, at - count), at).join(' ');
  if (before(2) === 'mise run') return taskProblem(doc, word, index);
  if (SCRIPT_RUNNERS.has(before(2))) return scriptProblem(doc, word, index);
  if (CONVEX_RUNNERS.has(before(3)) || (at === 0 && isConvexFunctionName(word, index))) return convexFunctionProblem(word, index);
  return pathProblem(doc, word, index, words.length > 1);
};

export const tokenProblems = (doc: string, token: string, index: DocIndex): string[] => {
  const words = token.split(/\s+/);
  return words.map((_, at) => wordProblem(doc, words, at, index)).filter((problem) => problem !== null);
};

export const docProblems = (doc: string, markdown: string, index: DocIndex): string[] =>
  inlineCodeSpans(markdown).flatMap(({ line, token }) => tokenProblems(doc, token, index).map((problem) => `${doc}:${line}: ${problem}`));

const miseTaskNames = (toml: string) => new Set([...toml.matchAll(MISE_TASK_HEADER)].map(([, quoted, bare]) => quoted ?? bare ?? ''));

const packageScriptNames = (json: string): Set<string> => {
  const parsed: unknown = JSON.parse(json);
  const scripts = typeof parsed === 'object' && parsed !== null && 'scripts' in parsed ? parsed.scripts : null;
  return new Set(typeof scripts === 'object' && scripts !== null ? Object.keys(scripts) : []);
};

const readIfPresent = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

const listedFiles = (root: string, which: readonly string[]): Set<string> => {
  const listed = execFileSync('git', ['ls-files', '-z', ...which], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return new Set(listed.split('\0').filter((path) => path !== '' && existsSync(join(root, path))));
};

const repositoryFiles = (root: string) => listedFiles(root, ['--cached', '--others', '--exclude-standard']);

const trackedFiles = (root: string) => listedFiles(root, ['--cached']);

export const repositoryIndex = (root: string): DocIndex => {
  const files = repositoryFiles(root);
  const directories = new Set<string>();
  for (const path of files) for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1)) directories.add(path.slice(0, at));
  const perProject = <T>(read: (folder: string) => T): Record<Project, T> => ({ '': read(root), web: read(join(root, 'web')), cli: read(join(root, 'cli')) });
  const sources = new Map<string, string | null>();
  return {
    files,
    directories,
    miseTasks: perProject((folder) => miseTaskNames(readIfPresent(join(folder, 'mise.toml')) ?? '')),
    packageScripts: perProject((folder) => packageScriptNames(readIfPresent(join(folder, 'package.json')) ?? '{}')),
    convexModule: (module) => {
      if (!sources.has(module)) {
        const path = `convex/${module}.ts`;
        sources.set(module, files.has(path) ? readFileSync(join(root, path), 'utf8') : null);
      }
      return sources.get(module) ?? null;
    },
  };
};

export const repositoryDocProblems = (root: string): string[] => {
  const index = repositoryIndex(root);
  return [...trackedFiles(root)]
    .filter(isScannedDoc)
    .sort()
    .flatMap((doc) => docProblems(doc, readFileSync(join(root, doc), 'utf8'), index));
};

const runAsScript = () => {
  const started = performance.now();
  const problems = repositoryDocProblems(process.cwd());
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(`${problems.length} doc references do not resolve (${seconds}s). Name what the code is called now, or drop the backticks for something that is gone or outside this repository.`);
    process.exit(1);
  }
  console.log(`Every path, Convex function, mise task and package script the docs name resolves (${seconds}s).`);
};

if (process.argv[1]?.endsWith('doc-refs.ts')) runAsScript();
