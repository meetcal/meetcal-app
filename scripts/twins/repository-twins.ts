import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { repositoryFiles } from '../check/repository-files';
import { findTwins, isTwinSource, type TwinGroup } from './find-twins';

export const KNOWN_TWINS_PATH = 'scripts/twins/known-twins.json';

const TWIN_ROOTS = ['src', 'convex', 'scripts', 'plugins'];

export const repositoryTwins = (root: string): TwinGroup[] =>
  findTwins(
    repositoryFiles(root, ...TWIN_ROOTS)
      .filter(isTwinSource)
      .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') })),
  );

const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === 'string');

export const knownTwins = (root: string): string[][] => {
  const parsed: unknown = JSON.parse(readFileSync(join(root, KNOWN_TWINS_PATH), 'utf8'));
  if (!Array.isArray(parsed) || !parsed.every(isIdList)) throw new Error(`${KNOWN_TWINS_PATH} must be a list of lists of path#name`);
  return parsed;
};
