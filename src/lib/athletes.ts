import { normalizeName } from '../../convex/lib/names';
import { isRecord } from '@/lib/is-record';
import {
  UNKNOWN_PLATFORM,
  type AthleteMeetResult,
  type LiftResult,
  type Platform,
} from '@/data/types/athletes';

const OPTIONAL_SESSION_FIELDS = ['date', 'startTime', 'weighInTime', 'displayDate'];

export const FRESH_SNAPSHOT_TTL_MS = 60 * 1000;

export function isSnapshotFresh(athletesSyncedAt: number, now: number): boolean {
  return athletesSyncedAt > 0 && now - athletesSyncedAt < FRESH_SNAPSHOT_TTL_MS;
}

export function isLiftResult(value: unknown): value is LiftResult {
  if (!isRecord(value)) return false;
  const row = value;
  if (
    typeof row.memberId !== 'string' ||
    typeof row.name !== 'string' || row.name.trim().length === 0 ||
    typeof row.age !== 'number' || !Number.isFinite(row.age) ||
    typeof row.club !== 'string' ||
    (row.wso !== undefined && typeof row.wso !== 'string') ||
    typeof row.gender !== 'string' ||
    typeof row.weightClass !== 'string' ||
    typeof row.entryTotal !== 'number' || !Number.isFinite(row.entryTotal) ||
    typeof row.adaptive !== 'boolean'
  ) return false;
  if (row.session === undefined) return true;
  if (!isRecord(row.session)) return false;
  const session = row.session;
  return (
    typeof session.number === 'number' && Number.isInteger(session.number) && session.number > 0 &&
    typeof session.platform === 'string' && session.platform.trim().length > 0 &&
    OPTIONAL_SESSION_FIELDS.every(
      (field) => session[field] === undefined || typeof session[field] === 'string',
    )
  );
}

export function normalizeLiftResult(value: unknown): LiftResult | null {
  if (!isRecord(value)) return null;
  const row = value;
  const toNumber = (field: unknown): number => {
    if (typeof field === 'number' && Number.isFinite(field)) return field;
    if (typeof field === 'string' && field.trim() !== '') {
      const parsed = Number(field);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  };
  const toText = (field: unknown): string => (typeof field === 'string' ? field : '');
  const candidate: Record<string, unknown> = {
    ...row,
    memberId: toText(row.memberId),
    age: toNumber(row.age),
    club: toText(row.club),
    gender: toText(row.gender),
    weightClass: toText(row.weightClass),
    entryTotal: toNumber(row.entryTotal),
    adaptive: row.adaptive === true,
  };
  if (typeof row.wso === 'string' && row.wso.length > 0) {
    candidate.wso = row.wso;
  } else {
    delete candidate.wso;
  }
  if (row.session === null) delete candidate.session;
  return isLiftResult(candidate) ? candidate : null;
}

export function normalizeLiftResults(values: readonly unknown[]): LiftResult[] {
  const athletes: LiftResult[] = [];
  for (const value of values) {
    const athlete = normalizeLiftResult(value);
    if (athlete) athletes.push(athlete);
  }
  return athletes;
}

export function uniqueAthleteNames(athletes: readonly { name: string }[] | readonly string[]): string[] {
  const names = new Set<string>();
  for (const athlete of athletes) {
    const name = typeof athlete === 'string' ? athlete : athlete.name;
    if (name?.trim()) names.add(name);
  }
  return Array.from(names);
}

export type BestsOwner = { name: string; memberId?: string };

export const bestsKey = ({ name, memberId }: BestsOwner): string => (memberId?.trim() ? `${name}|${memberId}` : name);

export function uniqueBestsOwners(athletes: readonly BestsOwner[]): BestsOwner[] {
  const owners = new Map<string, BestsOwner>();
  for (const { name, memberId } of athletes) {
    const owner = memberId?.trim() ? { name, memberId } : { name };
    if (name?.trim()) owners.set(bestsKey(owner), owner);
  }
  return Array.from(owners.values());
}

export function normalizeAthleteName(name: string | null | undefined): string {
  return normalizeName(name ?? '');
}

export type RosterMembers = ReadonlyMap<string, ReadonlySet<string>>;

export function rosterMembers(
  athletes: readonly Pick<LiftResult, 'memberId' | 'name'>[],
  roster = new Map<string, Set<string>>(),
  wanted?: ReadonlySet<string>,
): Map<string, Set<string>> {
  for (const { name, memberId } of athletes) {
    const key = normalizeAthleteName(name);
    if (!memberId?.trim() || !key || (wanted && !wanted.has(key))) continue;
    const ids = roster.get(key) ?? new Set<string>();
    ids.add(memberId);
    roster.set(key, ids);
  }
  return roster;
}

export function normalizePlatformKey(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isSamePlatform(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return normalizePlatformKey(a) === normalizePlatformKey(b);
}

function capitalizedPlatformWord(word: string): string {
  const initial = word.charAt(0).toUpperCase();
  return initial.charAt(0) + (initial.slice(1) + word.slice(1)).toLowerCase();
}

export function canonicalizePlatform(value: string | null | undefined): Platform {
  const collapsed = (value || '').trim().replace(/\s+/g, ' ');
  if (collapsed.length === 0) return UNKNOWN_PLATFORM;
  return collapsed
    .split(' ')
    .map(capitalizedPlatformWord)
    .join(' ');
}

export function filterSessionAthletes(
  athletes: LiftResult[],
  sessionNumber: number,
  platform: string,
): LiftResult[] {
  const normalizedPlatform = normalizePlatformKey(platform);
  return athletes.filter((athlete) => {
    const athleteSession = athlete.session;
    if (!athleteSession) return false;
    if (athleteSession.number !== sessionNumber) return false;
    return normalizePlatformKey(athleteSession.platform) === normalizedPlatform;
  });
}

export function freshRosterReplacesShown(freshCount: number, shownCount: number): boolean {
  return freshCount > 0 || shownCount === 0;
}

export type Lift = 'snatch' | 'cj';

type AttemptWeights = Pick<
  AthleteMeetResult,
  'snatch1' | 'snatch2' | 'snatch3' | 'cj1' | 'cj2' | 'cj3'
>;

export function attemptsOf<Row extends Partial<AttemptWeights>>(
  row: Row,
  lift: Lift,
): readonly [Row['snatch1' | 'cj1'], Row['snatch2' | 'cj2'], Row['snatch3' | 'cj3']] {
  return lift === 'snatch'
    ? [row.snatch1, row.snatch2, row.snatch3]
    : [row.cj1, row.cj2, row.cj3];
}

export function maxSuccessfulAttempt(
  attempts: (number | null | undefined)[],
): number | null {
  const successful = attempts.filter(
    (attempt): attempt is number => typeof attempt === 'number' && attempt > 0,
  );
  if (successful.length === 0) return null;
  return Math.max(...successful);
}

export function wasAttemptTaken(
  attempt: number | null | undefined,
): attempt is number {
  return typeof attempt === 'number' && attempt !== 0;
}

export function wasAttemptMade(
  attempt: number | null | undefined,
): attempt is number {
  return typeof attempt === 'number' && attempt > 0;
}
