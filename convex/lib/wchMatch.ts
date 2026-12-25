import { genderNamedByWords } from './gender';

export const MAX_FILE_ATTEMPTS = 3;

export const MATCH_SAMPLE = 20;
export const MATCH_SHARE = 0.3;
export const MIN_MATCHED = 3;

export type MatchSample = { nameKey: string; age: string; total: number };

export const enoughMatched = (matched: number, asked: number) => matched >= MIN_MATCHED && matched >= Math.ceil(asked * MATCH_SHARE);

const NARROWEST_FIRST = ['Masters', 'Under 10', 'Under 11', 'Under 12', 'Under 13', 'Under 14', 'Under 15', 'Under 16', 'Under 17', 'Junior', 'Under 23', 'Senior', 'Open'];

const breadth = (age: string) => {
  if (/^Masters \(\d+-\d+\)/.test(age)) return -2;
  if (/^Masters \(\d+\+\)/.test(age)) return -1;
  const index = NARROWEST_FIRST.findIndex((group) => age.startsWith(`${group} `));
  return index < 0 ? NARROWEST_FIRST.length : index;
};

export function narrowerCategory(candidate: string, current: string): boolean {
  if (candidate === current || candidate === 'Unclassified') return false;
  if (current === 'Unclassified') return true;
  if (/^\d+\+?kg$/.test(current)) return candidate.endsWith(' ' + current);
  const gender = genderNamedByWords(current.toLowerCase(), 'division');
  if (!gender || genderNamedByWords(candidate.toLowerCase(), 'division') !== gender) return false;
  return candidate.startsWith(current + ' ') || breadth(candidate) < breadth(current);
}
