import {
  addedEntries,
  branchChangelogVerdict,
  isUserFacingCliSource,
  releaseChangelogVerdict,
  sectionEntries,
  testOnlyModulePaths,
  waivesChangelog,
} from './cli-changelog';

const TEST_ONLY = new Set(['cli/src/commands/export_keys.rs']);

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
    testOnlySources: TEST_ONLY,
    bumpedVersion: null,
    ...overrides,
  });

describe('testOnlyModulePaths', () => {
  it('finds the files of modules declared under #[cfg(test)], wherever they are declared', () => {
    const sources = [
      { path: 'crates/meetcal-wire/src/lib.rs', text: 'pub mod names;\n#[cfg(any(test, feature = "testing"))]\n#[allow(clippy::panic, reason = "tests")]\npub mod testing;\n' },
      { path: 'crates/meetcal-wire/src/names.rs', text: '' },
      { path: 'crates/meetcal-wire/src/testing/mod.rs', text: 'mod fixture;\n' },
      { path: 'crates/meetcal-wire/src/testing/fixture.rs', text: '' },
      { path: 'cli/src/commands/mod.rs', text: 'pub mod meet;\n#[cfg(test)]\nmod export_keys;\n' },
      { path: 'cli/src/commands/export_keys.rs', text: '' },
      { path: 'cli/src/commands/meet.rs', text: '' },
      { path: 'cli/src/utils/backend.rs', text: '#[cfg(test)]\nmod wire_fixtures;\n#[cfg(test)]\nmod tests {\n}\n' },
      { path: 'cli/src/utils/backend/wire_fixtures.rs', text: '' },
    ];
    expect([...testOnlyModulePaths(sources)].sort()).toEqual([
      'cli/src/commands/export_keys.rs',
      'cli/src/utils/backend/wire_fixtures.rs',
      'crates/meetcal-wire/src/testing/fixture.rs',
      'crates/meetcal-wire/src/testing/mod.rs',
    ]);
  });
});

describe('isUserFacingCliSource', () => {
  it('counts the sources the CLI is built from and leaves out tests, docs and test-only modules', () => {
    expect(isUserFacingCliSource('cli/src/commands/meet.rs', TEST_ONLY)).toBe(true);
    expect(isUserFacingCliSource('cli/src/main.rs', TEST_ONLY)).toBe(true);
    expect(isUserFacingCliSource('crates/meetcal-wire/src/format.rs', TEST_ONLY)).toBe(true);
    expect(isUserFacingCliSource('cli/tests/parser.rs', TEST_ONLY)).toBe(false);
    expect(isUserFacingCliSource('cli/CHANGELOG.md', TEST_ONLY)).toBe(false);
    expect(isUserFacingCliSource('cli/docs/releasing.md', TEST_ONLY)).toBe(false);
    expect(isUserFacingCliSource('cli/src/commands/export_keys.rs', TEST_ONLY)).toBe(false);
    expect(isUserFacingCliSource('web/src/main.rs', TEST_ONLY)).toBe(false);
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
  it('fails a version with no section, or with an empty one', () => {
    expect(releaseChangelogVerdict(RELEASED, '4.1.0')).toEqual({ ok: false, problem: expect.stringContaining('no "## 4.1.0" section') });
    expect(releaseChangelogVerdict('## 4.1.0\n\n### Fixed\n\n## 4.0.1\n- a\n', '4.1.0')).toEqual({
      ok: false,
      problem: expect.stringContaining('empty'),
    });
  });

  it('fails a branch that bumps the crate without a section for its new version', () => {
    expect(branch({ changedPaths: ['cli/Cargo.toml'], bumpedVersion: '4.1.0', headChangelog: withUnreleased('- New.') })).toEqual({
      ok: false,
      problem: expect.stringContaining('no "## 4.1.0" section'),
    });
    expect(branch({ changedPaths: ['cli/Cargo.toml'], bumpedVersion: '4.0.1' }).ok).toBe(true);
  });

});
