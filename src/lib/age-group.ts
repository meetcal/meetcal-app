export type MinorAgeGroup = 'under13' | '13to17';
export type KnownAgeGroup = MinorAgeGroup | 'adult';

const MINIMUM_ACCOUNT_AGE = 13;
const OLDER_TEEN_AGE = 16;
const ADULT_AGE = 18;

export const AGE_LIMITS = [MINIMUM_ACCOUNT_AGE, OLDER_TEEN_AGE, ADULT_AGE] as const;

export type AgeRange = { from: number | null | undefined; to: number | null | undefined };

export function ageGroupOf({ from, to }: AgeRange): KnownAgeGroup | null {
  const youngest = from ?? null;
  const oldest = to ?? null;
  if (youngest === null && oldest === null) return null;
  if (youngest !== null && youngest >= ADULT_AGE) return 'adult';
  if (youngest !== null && youngest >= MINIMUM_ACCOUNT_AGE) return '13to17';
  return oldest !== null && oldest <= MINIMUM_ACCOUNT_AGE ? 'under13' : '13to17';
}

export const isMinorAgeGroup = (value: unknown): value is MinorAgeGroup => value === 'under13' || value === '13to17';

export const isAgeGroup = (value: unknown): value is KnownAgeGroup => value === 'adult' || isMinorAgeGroup(value);
