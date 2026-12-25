import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const MAX_LISTED_BYTES = 64 * 1024 * 1024;

const listedFiles = (root: string, which: readonly string[]): string[] =>
  execFileSync('git', ['ls-files', '-z', ...which], { cwd: root, encoding: 'utf8', maxBuffer: MAX_LISTED_BYTES })
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(root, path)));

export const repositoryFiles = (root: string): string[] => listedFiles(root, ['--cached', '--others', '--exclude-standard']);

export const trackedFiles = (root: string): string[] => listedFiles(root, ['--cached']);
