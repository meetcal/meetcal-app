import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findTwins, isTwinSource, type TwinGroup } from './find-twins';

export const KNOWN_TWINS_PATH = 'scripts/twins/known-twins.json';

const TWIN_ROOTS = ['src', 'convex', 'scripts', 'plugins'];

const listedFiles = (root: string): string[] =>
  execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...TWIN_ROOTS], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).split('\0');

export const repositoryTwins = (root: string): TwinGroup[] =>
  findTwins(
    listedFiles(root)
      .filter((path) => isTwinSource(path) && existsSync(join(root, path)))
      .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') })),
  );

const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === 'string');

export const knownTwins = (root: string): string[][] => {
  const parsed: unknown = JSON.parse(readFileSync(join(root, KNOWN_TWINS_PATH), 'utf8'));
  if (!Array.isArray(parsed) || !parsed.every(isIdList)) throw new Error(`${KNOWN_TWINS_PATH} must be a list of lists of path#name`);
  return parsed;
};
