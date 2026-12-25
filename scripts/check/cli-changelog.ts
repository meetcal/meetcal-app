export const CLI_CHANGELOG_PATH = 'cli/CHANGELOG.md';
const UNRELEASED_HEADING = 'Unreleased';
export const NO_CHANGELOG_TRAILER = 'Changelog';
const NO_CHANGELOG_VALUE = 'none';

export const CLI_SOURCE_FOLDERS = ['cli/src', 'crates/meetcal-wire/src'];
const TEST_ONLY_MODULE = /#\[cfg\((?:test|any\(test, feature = "testing"\))\)\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/g;
const CRATE_ROOTS = new Set(['main.rs', 'lib.rs', 'mod.rs']);

export type RustSource = { path: string; text: string };

const childModuleDirectory = (path: string): string => {
  const slash = path.lastIndexOf('/');
  const directory = path.slice(0, slash);
  const file = path.slice(slash + 1);
  return CRATE_ROOTS.has(file) ? directory : `${directory}/${file.replace(/\.rs$/, '')}`;
};

export function testOnlyModulePaths(sources: readonly RustSource[]): Set<string> {
  const declared = sources.flatMap((source) =>
    [...source.text.matchAll(TEST_ONLY_MODULE)].map(([, name]) => `${childModuleDirectory(source.path)}/${name}`),
  );
  const isDeclared = (path: string) => declared.some((module) => path === `${module}.rs` || path.startsWith(`${module}/`));
  return new Set(sources.map((source) => source.path).filter(isDeclared));
}

export const isUserFacingCliSource = (path: string, testOnly: ReadonlySet<string>): boolean =>
  path.endsWith('.rs') && CLI_SOURCE_FOLDERS.some((folder) => path.startsWith(`${folder}/`)) && !testOnly.has(path);

const RELEASE_HEADING = /^##\s+(.+?)\s*$/;

const sectionHeadingName = (line: string): string | null => RELEASE_HEADING.exec(line)?.[1] ?? null;

const isEntryLine = (line: string) => line.trim() !== '' && !line.trimStart().startsWith('#');

export function sectionEntries(changelog: string, heading: string): string[] | null {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => sectionHeadingName(line)?.split(/\s+/)[0]?.toLowerCase() === heading.toLowerCase());
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => sectionHeadingName(line) !== null);
  return (end < 0 ? rest : rest.slice(0, end)).filter(isEntryLine).map((line) => line.trim());
}

export function addedEntries(before: readonly string[], after: readonly string[]): string[] {
  const remaining = new Map<string, number>();
  for (const line of before) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  return after.filter((line) => {
    const count = remaining.get(line) ?? 0;
    if (count === 0) return true;
    remaining.set(line, count - 1);
    return false;
  });
}

export const waivesChangelog = (trailerValues: readonly string[]): boolean =>
  trailerValues.some((value) => value.trim().toLowerCase() === NO_CHANGELOG_VALUE);

export type BranchChangelogInput = {
  changedPaths: readonly string[];
  baseChangelog: string;
  headChangelog: string;
  trailerValues: readonly string[];
  testOnlySources: ReadonlySet<string>;
  bumpedVersion: string | null;
};

export type ChangelogVerdict = { ok: true; reason: string } | { ok: false; problem: string };

export function branchChangelogVerdict(input: BranchChangelogInput): ChangelogVerdict {
  if (input.bumpedVersion !== null) {
    const release = releaseChangelogVerdict(input.headChangelog, input.bumpedVersion);
    if (!release.ok) return release;
  }
  const sources = input.changedPaths.filter((path) => isUserFacingCliSource(path, input.testOnlySources));
  if (sources.length === 0) return { ok: true, reason: 'No CLI source changed' };
  if (waivesChangelog(input.trailerValues)) {
    return { ok: true, reason: `A commit carries "${NO_CHANGELOG_TRAILER}: ${NO_CHANGELOG_VALUE}"` };
  }
  const after = sectionEntries(input.headChangelog, UNRELEASED_HEADING);
  const before = sectionEntries(input.baseChangelog, UNRELEASED_HEADING) ?? [];
  const added = after === null ? [] : addedEntries(before, after);
  if (added.length > 0) return { ok: true, reason: `${CLI_CHANGELOG_PATH} gains ${added.length} line(s) under "## ${UNRELEASED_HEADING}"` };
  return {
    ok: false,
    problem: [
      `The branch changes CLI sources (${sources.join(', ')})`,
      `but adds nothing under "## ${UNRELEASED_HEADING}" in ${CLI_CHANGELOG_PATH}.`,
      `Describe what a user of the CLI sees change there (add the section at the top if it is missing),`,
      `or, when nothing a user sees changes, add the trailer "${NO_CHANGELOG_TRAILER}: ${NO_CHANGELOG_VALUE}" to a commit on the branch.`,
    ].join(' '),
  };
}

export function releaseChangelogVerdict(changelog: string, version: string): ChangelogVerdict {
  const entries = sectionEntries(changelog, version);
  if (entries === null) {
    return { ok: false, problem: `${CLI_CHANGELOG_PATH} has no "## ${version}" section: rename "## ${UNRELEASED_HEADING}" to it before tagging` };
  }
  if (entries.length === 0) return { ok: false, problem: `${CLI_CHANGELOG_PATH}'s "## ${version}" section is empty` };
  return { ok: true, reason: `${CLI_CHANGELOG_PATH} describes ${version} in ${entries.length} line(s)` };
}
