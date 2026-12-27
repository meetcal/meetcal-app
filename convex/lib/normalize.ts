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

export function athleteGenderLabel(stored: string): string {
  const gender = normalizeGender(stored);
  if (gender === 'Men') return 'Male';
  if (gender === 'Women') return 'Female';
  return gender;
}

export const normalizeAgeCategory = (value: string): string => titleCase(value);

export function normalizeFederation(value: string): string {
  const normalized = value.trim();
  return ['usaw', 'iwf', 'umwf', 'bwl', 'wch'].includes(normalized.toLowerCase()) ? normalized.toUpperCase() : normalized;
}

export const classKey = (row: { ageCategory: string; gender: string; weightClass: string }) =>
  JSON.stringify([normalizeAgeCategory(row.ageCategory), normalizeGender(row.gender), row.weightClass]);
