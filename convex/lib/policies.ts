import type { Doc } from '../_generated/dataModel';

export type PolicyVersions = Pick<Doc<'policy_acceptances'>, 'termsVersion' | 'privacyVersion'>;

export const POLICY_EFFECTIVE_DATES = {
  terms: ['2026-12-28'],
  privacy: ['2026-12-28', '2026-12-30'],
} as const satisfies Record<string, readonly [string, ...string[]]>;

function versionOn(dates: readonly [string, ...string[]], day: string): string {
  return dates.reduce((inForce, date) => (date <= day ? date : inForce), dates[0]);
}

export function policyVersionsAt(time: number): PolicyVersions {
  const day = new Date(time).toISOString().slice(0, 10);
  return { termsVersion: versionOn(POLICY_EFFECTIVE_DATES.terms, day), privacyVersion: versionOn(POLICY_EFFECTIVE_DATES.privacy, day) };
}
