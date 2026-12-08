import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  addedEntries,
  branchChangelogVerdict,
  isUserFacingCliSource,
  releaseChangelogVerdict,
  sectionEntries,
  waivesChangelog,
} from './cli-changelog';

const RELEASED = ['# Changelog', '', '## 4.0.1', '', '### Fixed', '', '- Club reports count each lifter once.', ''].join('\n');

const withUnreleased = (...entries: string[]) =>
  ['# Changelog', '', '## Unreleased', '', '### Fixed', '', ...entries, '', '## 4.0.1', '', '### Fixed', '', '- Club reports count each lifter once.', ''].join(
    '\n',
  );

const branch = (overrides: Partial<Parameters<typeof branchChangelogVerdict>[0]>) =>
  branchChangelogVerdict({
    changedPaths: ['cli/src/commands/meet.rs'],
    baseChangelog: RELEASED,
    headChangelog: RELEASED,
    trailerValues: [],
    ...overrides,
  });

describe('isUserFacingCliSource', () => {
  it('counts the CLI crate sources and leaves out its tests, docs and test-only modules', () => {
    expect(isUserFacingCliSource('cli/src/commands/meet.rs')).toBe(true);
    expect(isUserFacingCliSource('cli/src/main.rs')).toBe(true);
    expect(isUserFacingCliSource('cli/tests/parser.rs')).toBe(false);
    expect(isUserFacingCliSource('cli/CHANGELOG.md')).toBe(false);
    expect(isUserFacingCliSource('cli/docs/releasing.md')).toBe(false);
    expect(isUserFacingCliSource('cli/src/fuzz_config.rs')).toBe(false);
    expect(isUserFacingCliSource('web/src/main.rs')).toBe(false);
  });
});

describe('sectionEntries', () => {
  it('reads the lines of a section up to the next release heading, without blanks or subheadings', () => {
    expect(sectionEntries(withUnreleased('- `meet` lists sessions in order.'), 'Unreleased')).toEqual(['- `meet` lists sessions in order.']);
    expect(sectionEntries(withUnreleased(), '4.0.1')).toEqual(['- Club reports count each lifter once.']);
  });

  it('matches a heading by its first word, case-insensitively, and nothing that merely starts the same', () => {
    expect(sectionEntries('## unreleased (next)\n- a\n', 'Unreleased')).toEqual(['- a']);
    expect(sectionEntries('## 4.0.10\n- a\n', '4.0.1')).toBeNull();
  });

  it('answers null for a missing section and an empty list for an empty one', () => {
    expect(sectionEntries(RELEASED, 'Unreleased')).toBeNull();
    expect(sectionEntries(withUnreleased(), 'Unreleased')).toEqual([]);
  });
});

describe('addedEntries', () => {
  it('keeps the lines the head adds, counting repeats', () => {
    expect(addedEntries(['- a', '- b'], ['- a', '- b', '- c'])).toEqual(['- c']);
    expect(addedEntries(['- a'], ['- a', '- a'])).toEqual(['- a']);
    expect(addedEntries(['- a', '- b'], ['- a'])).toEqual([]);
  });
});

describe('waivesChangelog', () => {
  it('takes "none" in any case and nothing else', () => {
    expect(waivesChangelog([' None '])).toBe(true);
    expect(waivesChangelog(['yes', 'later'])).toBe(false);
    expect(waivesChangelog([])).toBe(false);
  });
});

describe('branchChangelogVerdict', () => {
  it('passes a branch that changes no CLI source', () => {
    expect(branch({ changedPaths: ['src/app/index.tsx', 'cli/tests/parser.rs', 'cli/README.md'] }).ok).toBe(true);
  });

  it('fails a CLI source change with no unreleased lines, naming the files, the section and the trailer', () => {
    const verdict = branch({});
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.problem).toContain('cli/src/commands/meet.rs');
    expect(verdict.problem).toContain('## Unreleased');
    expect(verdict.problem).toContain('Changelog: none');
  });

  it('passes when the branch adds an unreleased section with an entry', () => {
    expect(branch({ headChangelog: withUnreleased('- `meet` lists sessions in order.') }).ok).toBe(true);
  });

  it('passes when the branch adds a line to an unreleased section that already exists', () => {
    const base = withUnreleased('- `records` trims its filters.');
    expect(branch({ baseChangelog: base, headChangelog: withUnreleased('- `records` trims its filters.', '- `meet` lists sessions in order.') }).ok).toBe(true);
  });

  it('fails when the unreleased section is unchanged, empty, or only reworded into a released section', () => {
    const base = withUnreleased('- `records` trims its filters.');
    expect(branch({ baseChangelog: base, headChangelog: base }).ok).toBe(false);
    expect(branch({ headChangelog: withUnreleased() }).ok).toBe(false);
    expect(branch({ headChangelog: `${RELEASED}\n- another 4.0.1 line\n` }).ok).toBe(false);
  });

  it('passes a CLI source change when a commit carries the trailer', () => {
    expect(branch({ trailerValues: ['none'] }).ok).toBe(true);
  });
});

describe('releaseChangelogVerdict', () => {
  it('passes a version with a section that holds an entry', () => {
    expect(releaseChangelogVerdict(RELEASED, '4.0.1').ok).toBe(true);
  });

  it('fails a version with no section, or with an empty one', () => {
    expect(releaseChangelogVerdict(RELEASED, '4.1.0')).toEqual({ ok: false, problem: expect.stringContaining('no "## 4.1.0" section') });
    expect(releaseChangelogVerdict('## 4.1.0\n\n### Fixed\n\n## 4.0.1\n- a\n', '4.1.0')).toEqual({
      ok: false,
      problem: expect.stringContaining('empty'),
    });
  });

  it("describes the crate's current version", () => {
    const root = join(__dirname, '..', '..');
    const version = /^version = "([^"]+)"/m.exec(readFileSync(join(root, 'cli', 'Cargo.toml'), 'utf8'))?.[1];
    expect(version).toBeDefined();
    expect(releaseChangelogVerdict(readFileSync(join(root, 'cli', 'CHANGELOG.md'), 'utf8'), version ?? '').ok).toBe(true);
  });
});
