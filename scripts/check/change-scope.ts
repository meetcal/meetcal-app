import { spawnSync } from 'node:child_process';

const BASE_REF = 'origin/master';

const git = (...args: string[]): string => {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Could not read change scope: git ${args[0]}`);
  return result.stdout;
};

const nulSeparated = (output: string) => output.split('\0').filter(Boolean);

export function changedPaths(): string[] | null {
  try {
    const base = git('merge-base', BASE_REF, 'HEAD').trim();
    const committedOnBranch = git('diff', '--name-only', '-z', '--no-renames', base, 'HEAD');
    const stagedAgainstHead = git('diff', '--cached', '--name-only', '-z', '--no-renames', 'HEAD');
    const unstaged = git('diff', '--name-only', '-z', '--no-renames');
    const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
    return [...new Set([committedOnBranch, stagedAgainstHead, unstaged, untracked].flatMap(nulSeparated))];
  } catch {
    return null;
  }
}

export const stagedPaths = (): string[] => nulSeparated(git('diff', '--cached', '--name-only', '-z', '--no-renames'));

export const headCommit = (): string => git('rev-parse', 'HEAD').trim();

export const hooksDirectory = (): string => git('rev-parse', '--path-format=absolute', '--git-path', 'hooks').trim();
