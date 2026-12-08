import { join } from 'node:path';

import { docProblems, inlineCodeSpans, isScannedDoc, repositoryDocProblems, tokenProblems, type DocIndex } from './doc-refs';

const FILES = [
  'AGENTS.md',
  'docs/backend.md',
  'convex/ingest.ts',
  'convex/ingest/meets.ts',
  'convex/results.ts',
  'convex/scrapers/lifters.ts',
  'src/lib/startup-splash.ts',
  'src/utils/dateTime.la.property.test.ts',
  'web/AGENTS.md',
  'web/src/utils/http.rs',
  'web/src/utils/api/mod.rs',
  'cli/src/utils/backend.rs',
];

const CONVEX_SOURCES: Record<string, string> = {
  ingest: "export * from './ingest/meets';\n",
  'ingest/meets': 'export const setMeetStatus = internalMutation({\nconst hidden = 1;\nexport { hidden as visible };\n',
  results: 'export const wrapped = query({\nexport async function helper() {}\n',
  'scrapers/lifters': 'export const run = internalAction({\n',
};

const directoriesOf = (files: readonly string[]) =>
  new Set(files.flatMap((path) => path.split('/').slice(0, -1).map((_, at, segments) => segments.slice(0, at + 1).join('/'))));

const INDEX: DocIndex = {
  files: new Set(FILES),
  directories: directoriesOf(FILES),
  miseTasks: { '': new Set(['check', 'app:test', 'app:start']), web: new Set(['check-all']), cli: new Set(['check-all', 'run']) },
  packageScripts: { '': new Set(['lint', 'start', 'ios', 'maestro:test']), web: new Set(['test:e2e']), cli: new Set() },
  convexModule: (module) => CONVEX_SOURCES[module] ?? null,
};

const problems = (doc: string, token: string) => tokenProblems(doc, token, INDEX);

describe('inlineCodeSpans', () => {
  it('reads inline code with its line and skips fenced blocks', () => {
    const markdown = ['Run `mise run check` first.', '```sh', '`not/read.ts`', '```', 'Then `src/a.ts` and `b`.'].join('\n');
    expect(inlineCodeSpans(markdown)).toEqual([
      { line: 1, token: 'mise run check' },
      { line: 5, token: 'src/a.ts' },
      { line: 5, token: 'b' },
    ]);
  });
});

describe('isScannedDoc', () => {
  it('scans the agent guides, the READMEs, the docs folders and the skills but not vendored skills or other Markdown', () => {
    for (const path of ['AGENTS.md', 'web/AGENTS.md', 'cli/AGENTS.md', 'README.md', 'cli/README.md', 'docs/testing.md', 'web/docs/a/b.md', 'cli/docs/releasing.md', '.codex/skills/finish-work/SKILL.md']) {
      expect(isScannedDoc(path)).toBe(true);
    }
    for (const path of ['web/README.md', 'cli/CHANGELOG.md', '.codex/skills/grilling/SKILL.md', '.codex/skills/grill-me/SKILL.md', 'docs/notes.txt']) {
      expect(isScannedDoc(path)).toBe(false);
    }
  });
});

describe('paths', () => {
  it('accepts files, folders and globs that exist from the root, the project or the doc folder', () => {
    expect(problems('AGENTS.md', 'src/lib/startup-splash.ts')).toEqual([]);
    expect(problems('AGENTS.md', 'convex/')).toEqual([]);
    expect(problems('AGENTS.md', 'src/utils/dateTime.*property.test.ts')).toEqual([]);
    expect(problems('web/AGENTS.md', 'src/utils/http.rs')).toEqual([]);
    expect(problems('web/AGENTS.md', '../docs/backend.md')).toEqual([]);
  });

  it('refuses a path under a real top-level folder that does not exist', () => {
    expect(problems('AGENTS.md', 'src/lib/startup-timing.ts')).toEqual(['`src/lib/startup-timing.ts` names a path that does not exist']);
    expect(problems('AGENTS.md', 'src/utils/time.*.test.ts')).toEqual(['`src/utils/time.*.test.ts` names a path that does not exist']);
    expect(problems('web/AGENTS.md', '../http.rs')).toEqual(['`../http.rs` names a path that does not exist']);
  });

  it('accepts a partial file path that ends a real one, and refuses one that ends none', () => {
    expect(problems('AGENTS.md', 'lib/startup-splash.ts')).toEqual([]);
    expect(problems('cli/AGENTS.md', 'utils/backend.rs')).toEqual([]);
    expect(problems('AGENTS.md', 'lib/startup-timing.ts')).toEqual(['`lib/startup-timing.ts` names a file no path in the repository ends with']);
  });

  it('skips placeholders, routes, domains, built output, bare file names and non-file partial paths', () => {
    for (const token of [
      'src/components/<feature>/',
      'tests/<command>.rs',
      '/schedule-builder',
      '/users/me/*',
      'api.meetcal.app',
      'usaweightlifting.sport80.com/public/events',
      'ios/',
      'web/dist/index.html',
      'dist/seo/schedule-builder.html',
      'web/node_modules',
      'pass.json',
      '.tsx',
      'meetcal/homebrew-tap',
      'utils/api',
      '~/.local/bin/simgate',
      'https://meetcal.app',
    ]) {
      expect(problems('AGENTS.md', token)).toEqual([]);
    }
  });

  it('checks paths inside a command only under a real top-level folder', () => {
    expect(problems('AGENTS.md', 'bun src/lib/startup-splash.ts')).toEqual([]);
    expect(problems('AGENTS.md', 'bun scripts/gone.ts')).toEqual([]);
    expect(problems('AGENTS.md', 'bun src/lib/gone.ts')).toEqual(['`src/lib/gone.ts` names a path that does not exist']);
    expect(problems('AGENTS.md', "rg \"a|b\" src --glob '!*test*'")).toEqual([]);
  });
});

describe('Convex functions', () => {
  it('accepts a function the module exports, directly, by re-export or by an export list', () => {
    expect(problems('AGENTS.md', 'results:wrapped')).toEqual([]);
    expect(problems('AGENTS.md', 'results:helper')).toEqual([]);
    expect(problems('AGENTS.md', 'ingest:setMeetStatus')).toEqual([]);
    expect(problems('AGENTS.md', 'ingest:visible')).toEqual([]);
    expect(problems('AGENTS.md', 'scrapers/lifters:run')).toEqual([]);
    expect(problems('AGENTS.md', 'results:*')).toEqual([]);
  });

  it('refuses a function the module does not export and a module that does not exist', () => {
    expect(problems('AGENTS.md', 'results:page')).toEqual(['`results:page` names a function convex/results.ts does not export']);
    expect(problems('AGENTS.md', 'ingest:hidden')).toEqual(['`ingest:hidden` names a function convex/ingest.ts does not export']);
    expect(problems('AGENTS.md', 'leaderboard:rank')).toEqual(['`leaderboard:rank` names a Convex module that does not exist (convex/leaderboard.ts)']);
  });

  it('reads a function run from the Convex CLI or written before its arguments', () => {
    expect(problems('AGENTS.md', `npx convex run ingest:setMeetStatus '{"name":"…"}'`)).toEqual([]);
    expect(problems('AGENTS.md', 'bunx convex run results:gone')).toEqual(['`results:gone` names a function convex/results.ts does not export']);
    expect(problems('AGENTS.md', `results:gone '{"meet":"…"}'`)).toEqual(['`results:gone` names a function convex/results.ts does not export']);
  });

  it('leaves package script and mise task names that look like functions alone', () => {
    expect(problems('AGENTS.md', 'maestro:test')).toEqual([]);
    expect(problems('AGENTS.md', 'app:test')).toEqual([]);
  });
});

describe('mise tasks and package scripts', () => {
  it("accepts a task from the doc's project or the root, and from any project in a root doc", () => {
    expect(problems('AGENTS.md', 'mise run check')).toEqual([]);
    expect(problems('AGENTS.md', 'mise run check-all')).toEqual([]);
    expect(problems('AGENTS.md', 'mise run app:*')).toEqual([]);
    expect(problems('web/AGENTS.md', 'mise run check -- --plan')).toEqual([]);
    expect(problems('web/AGENTS.md', 'mise run run')).toEqual(['`mise run run` names a task no mise.toml defines']);
    expect(problems('AGENTS.md', 'mise run deploy')).toEqual(['`mise run deploy` names a task no mise.toml defines']);
  });

  it('accepts scripts from the project or root package.json, including alternatives', () => {
    expect(problems('AGENTS.md', 'bun run lint')).toEqual([]);
    expect(problems('AGENTS.md', 'mise exec -- bun run start|ios|maestro:test')).toEqual([]);
    expect(problems('web/docs/testing.md', 'npm run test:e2e')).toEqual([]);
    expect(problems('AGENTS.md', 'bun run start|deploy')).toEqual(['`run deploy` names a script no package.json defines']);
  });

  it('skips placeholders and quoted fragments', () => {
    expect(problems('AGENTS.md', 'mise run <task>')).toEqual([]);
    expect(problems('AGENTS.md', 'mise run …')).toEqual([]);
    expect(problems('AGENTS.md', `ssh … 'bash -lc "cd <worktree> && bun run start"'`)).toEqual([]);
  });
});

describe('docProblems', () => {
  it('reports each problem with its doc and line', () => {
    expect(docProblems('docs/backend.md', 'Fine `results:wrapped`.\nGone `results:page`.', INDEX)).toEqual([
      'docs/backend.md:2: `results:page` names a function convex/results.ts does not export',
    ]);
  });
});

it('resolves every reference the repository docs name', () => {
  expect(repositoryDocProblems(join(__dirname, '..', '..'))).toEqual([]);
});
