import { genderOfWord } from './gender';

export const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

export const foldedText = (text: string): string => squash(text).toLowerCase();

export function titleCase(value: string): string {
  const stripped = value.trim();
  if (!stripped) return stripped;
  return stripped
    .split(/\s+/)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

export function normalizeGender(value: string): string {
  const normalized = value.trim();
  return genderOfWord(normalized.toLowerCase(), 'stored') ?? titleCase(normalized);
}

export function storedGenderSpellings(gender: string): string[] {
  if (gender === 'Men') return ['Men', 'Male'];
  if (gender === 'Women') return ['Women', 'Female'];
  return [gender];
}

export function athleteGenderLabel(stored: string): string {
  const gender = normalizeGender(stored);
  if (gender === 'Men') return 'Male';
  if (gender === 'Women') return 'Female';
  return gender;
}

const AGE_CODES = new Map([
  ['u13', 'U13'],
  ['u15', 'U15'],
  ['u17', 'U17'],
  ['u20', 'U20'],
  ['u25', 'U25'],
]);

export function normalizeAgeCategory(value: string): string {
  const normalized = titleCase(value);
  return AGE_CODES.get(normalized.toLowerCase()) ?? normalized;
}

export function normalizeFederation(value: string): string {
  const normalized = value.trim();
  return ['usaw', 'iwf', 'umwf', 'bwl', 'wch'].includes(normalized.toLowerCase()) ? normalized.toUpperCase() : normalized;
}

export const classKey = (row: { ageCategory: string; gender: string; weightClass: string }) =>
  JSON.stringify([normalizeAgeCategory(row.ageCategory), normalizeGender(row.gender), row.weightClass]);
