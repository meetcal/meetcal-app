import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mergesCleanly } from './repository';

let folder = '';

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: folder, encoding: 'utf8' }).trim();

const commit = (from: string, file: string, text: string): string => {
  git('checkout', '--quiet', '--detach', from);
  writeFileSync(join(folder, file), text);
  git('add', '--all');
  git('commit', '--quiet', '--no-verify', '-m', file);
  return git('rev-parse', 'HEAD');
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'meetcal-gate-'));
  git('init', '--quiet', '--initial-branch=master');
  git('commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'first');
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('mergesCleanly', () => {
  it('accepts a moved master until it conflicts with the commit', () => {
    const shared = commit('master', 'shared.txt', 'shared\n');
    const head = commit(shared, 'shared.txt', 'ours\n');
    const elsewhere = commit(shared, 'elsewhere.txt', 'theirs\n');
    const clash = commit(elsewhere, 'shared.txt', 'theirs\n');
    expect(mergesCleanly({ head, base: elsewhere }, folder)).toBe(true);
    expect(mergesCleanly({ head, base: clash }, folder)).toBe(false);
  });

  it('fails instead of answering when git cannot try the merge', () => {
    expect(() => mergesCleanly({ head: 'missing', base: 'master' }, folder)).toThrow('Could not try the merge');
  });
});
