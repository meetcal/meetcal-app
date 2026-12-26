import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const MAX_LISTED_BYTES = 64 * 1024 * 1024;

export const nulSeparated = (output: string) => output.split('\0').filter(Boolean);

const listedFiles = (root: string, which: readonly string[]): string[] =>
  nulSeparated(execFileSync('git', ['ls-files', '-z', ...which], { cwd: root, encoding: 'utf8', maxBuffer: MAX_LISTED_BYTES }))
    .filter((path) => existsSync(join(root, path)));

export const repositoryFiles = (root: string, ...paths: string[]): string[] => listedFiles(root, ['--cached', '--others', '--exclude-standard', '--', ...paths]);

export const trackedFiles = (root: string): string[] => listedFiles(root, ['--cached']);
