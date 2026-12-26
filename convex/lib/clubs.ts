import { compareBytes, compareCollated } from './sort';

export function clubKey(club: string): string {
  return club.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export const sameClub = (a: string, b: string): boolean => clubKey(a) === clubKey(b);

export function clubSpellingGroups(spellings: Iterable<string>): [key: string, spellings: string[]][] {
  const groups = new Map<string, Set<string>>();
  for (const spelling of spellings) {
    const key = clubKey(spelling);
    if (key === '') continue;
    groups.set(key, (groups.get(key) ?? new Set()).add(spelling));
  }
  return [...groups].map(([key, set]): [string, string[]] => [key, [...set].sort(compareCollated)]).sort(([a], [b]) => compareBytes(a, b));
}

const mixedCase = (spelling: string) => spelling !== spelling.toUpperCase() && spelling !== spelling.toLowerCase();

export function clubLabel(spellings: readonly string[]): string {
  return spellings.find(mixedCase) ?? spellings[0] ?? '';
}

export function clubLabels(spellings: Iterable<string>): string[] {
  return clubSpellingGroups(spellings)
    .map(([, group]) => clubLabel(group))
    .sort(compareCollated);
}
