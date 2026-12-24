import { Platform } from 'react-native';
import { LiftResult } from '@/data/types/athletes';
import { isSamePlatform } from '@/lib/athletes';
import { foldForNameSearch, lowerNameMatchesSearchWords, searchWords } from '@/lib/name-search';
import { formatReferenceKg, MISSING_REFERENCE_VALUE } from '@/lib/reference-values';
import { platformSessionTimes } from '@/lib/schedule-lookup';
import type { YearBests } from '@/lib/start-list-api';
import type { Schedule } from '@/types/schedule';
import type { SessionDetails } from '@/types/start-list';
import { meetCalendarDateAnchor } from '@/utils/dateTime';
import { resolveWeighInTime } from '@/utils/time';
import { meetTimeZoneLabel, type MeetZone } from '@/utils/timezone';
import type { Href } from 'expo-router';

const WEIGHT_CLASS_NAN_SENTINEL = Infinity;

export function sortWeightClasses(a: string, b: string): number {
  const aNum = parseInt(a.replace(/[^\d]/g, ''), 10);
  const bNum = parseInt(b.replace(/[^\d]/g, ''), 10);
  const aSafe = Number.isNaN(aNum) ? WEIGHT_CLASS_NAN_SENTINEL : aNum;
  const bSafe = Number.isNaN(bNum) ? WEIGHT_CLASS_NAN_SENTINEL : bNum;
  if (aSafe !== bSafe) return aSafe - bSafe;
  const aHasPlus = a.includes('+');
  const bHasPlus = b.includes('+');
  if (aHasPlus && !bHasPlus) return 1;
  if (!aHasPlus && bHasPlus) return -1;
  return 0;
}

export function createNameComparator() {
  return new Intl.Collator().compare;
}

const TIME_24H_REGEX = /^(\d{1,2}):(\d{2})$/;
const TIME_12H_REGEX = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i;

export function parseStartTimeToMinutes(startTime: string): number | null {
  const trimmed = startTime.trim();
  const match12 = trimmed.match(TIME_12H_REGEX);
  if (match12) {
    const hours = Number(match12[1]);
    const minutes = Number(match12[2]);
    const period = (match12[3] ?? "").toUpperCase();
    if (
      Number.isNaN(hours) ||
      Number.isNaN(minutes) ||
      hours < 1 ||
      hours > 12 ||
      minutes < 0 ||
      minutes > 59
    ) {
      return null;
    }
    let hour24 = hours % 12;
    if (period === "PM") hour24 += 12;
    return hour24 * 60 + minutes;
  }

  const match24 = trimmed.match(TIME_24H_REGEX);
  if (match24) {
    const hours = Number(match24[1]);
    const minutes = Number(match24[2]);
    if (
      Number.isNaN(hours) ||
      Number.isNaN(minutes) ||
      hours < 0 ||
      hours > 23 ||
      minutes < 0 ||
      minutes > 59
    ) {
      return null;
    }
    return hours * 60 + minutes;
  }

  return null;
}

export function compareStartTimes(a: string, b: string): number {
  const aMinutes = parseStartTimeToMinutes(a);
  const bMinutes = parseStartTimeToMinutes(b);
  if (aMinutes != null && bMinutes != null) return aMinutes - bMinutes;
  if (aMinutes != null) return -1;
  if (bMinutes != null) return 1;
  return a.localeCompare(b);
}

export function compareCalendarDates(a: string, b: string): number {
  return a.localeCompare(b);
}

export { requestCalendarPermissions } from '@/utils/calendar';

export const STARRED_CLUBS_FILTER = 'Favorites';

export function startListAthleteKey(athlete: Pick<LiftResult, 'memberId' | 'name'>): string {
  return `${athlete.memberId}_${athlete.name}`;
}

export function getChevronIcon(direction: 'down' | 'right'): string {
  return Platform.select({
    ios: `chevron.${direction}`,
    android: direction === 'right' ? 'chevron-forward' : 'chevron-down'
  }) || `chevron.${direction}`;
}

export function getSaveIcon(): string {
  return Platform.select({
    ios: "square.and.arrow.down",
    android: "download"
  }) || "square.and.arrow.down";
}

export function getCloseIcon(): string {
  return Platform.select({
    ios: "xmark",
    android: "close"
  }) || "xmark";
}

export function formatSessionDisplayDate(
  displayDate?: string,
  fullDate?: string,
): string {
  if (!displayDate && !fullDate) return '';
  const normalized = displayDate?.toLowerCase();
  if (normalized === 'today' || normalized === 'tomorrow') return displayDate || '';
  const anchor = meetCalendarDateAnchor(fullDate);
  if (anchor) {
    return anchor.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC'
    });
  }
  return displayDate || fullDate || '';
}

export function getAgeCategory(age: number): string {
  if (!Number.isFinite(age) || age <= 0) return 'Unknown';
  if (age <= 13) return 'U13';
  if (age >= 14 && age <= 15) return 'U15';
  if (age >= 16 && age <= 17) return 'U17';
  if (age >= 18 && age <= 20) return 'Junior';
  if (age >= 21 && age <= 34) return 'Senior';
  if (age >= 90) return 'Masters 90+';
  const mastersStart = Math.floor((age - 35) / 5) * 5 + 35;
  return `Masters ${mastersStart}`;
}

export function parseWeightClasses(weightClass: string): string[] {
  if (!weightClass) return [];
  const classes = weightClass.split(' / ');
  const weightClasses = new Set<string>();
  classes.forEach(classStr => {
    const trimmedClass = classStr.trim();
    const match = trimmedClass.match(/^(\+)?(\d+)(\+)?\s*(?:kg)?$/i);
    if (match && match[2]) {
      const plus = match[1] || match[3] ? '+' : '';
      weightClasses.add(`${match[2]}${plus}kg`);
    }
  });
  return Array.from(weightClasses);
}

function athleteWeightClassLabel(athlete: Pick<LiftResult, 'weightClass'>): string {
  return parseWeightClasses(athlete.weightClass).join(' / ') || athlete.weightClass;
}

export function athleteEntryFacts(
  athlete: Pick<LiftResult, 'weightClass' | 'age' | 'club' | 'entryTotal'>,
): Record<'club' | 'weightClass' | 'age' | 'entryTotal', string> {
  return {
    club: athlete.club || MISSING_REFERENCE_VALUE,
    weightClass: athleteWeightClassLabel(athlete) || MISSING_REFERENCE_VALUE,
    age: athlete.age > 0 ? String(athlete.age) : MISSING_REFERENCE_VALUE,
    entryTotal: formatReferenceKg(athlete.entryTotal),
  };
}

export function athleteSummaryLine(
  athlete: Pick<LiftResult, 'weightClass' | 'age' | 'club'>,
): string {
  return [
    athleteWeightClassLabel(athlete),
    athlete.age > 0 ? `Age ${athlete.age}` : '',
    athlete.club,
  ]
    .filter(Boolean)
    .join(' • ');
}

export type AthleteSortOption =
  | 'alphabetical'
  | 'entryTotal'
  | 'bestTotal'
  | 'bestSnatch'
  | 'bestCJ';

export const ATHLETE_SORT_OPTIONS: readonly { value: AthleteSortOption; label: string }[] = [
  { value: 'alphabetical', label: 'A-Z' },
  { value: 'entryTotal', label: 'Entry Total' },
  { value: 'bestTotal', label: 'Best Total' },
  { value: 'bestSnatch', label: 'Best Sn' },
  { value: 'bestCJ', label: 'Best CJ' },
];

export function isAthleteSortOption(value: string): value is AthleteSortOption {
  return ATHLETE_SORT_OPTIONS.some((option) => option.value === value);
}

export function isBestLiftSort(sort: string): boolean {
  return sort === 'bestTotal' || sort === 'bestSnatch' || sort === 'bestCJ';
}

export function isPremiumStartListPill(id: string, value: string): boolean {
  return id === 'sort' && isBestLiftSort(value);
}

export function effectiveStartListSort(
  sort: AthleteSortOption,
  isSubscribed: boolean | null,
): AthleteSortOption {
  return isBestLiftSort(sort) && isSubscribed !== true ? 'alphabetical' : sort;
}

export interface StartListFilters {
  weightClass: string;
  club: string;
  ageGroup: string;
  adaptive: string;
  gender: string;
  wso: string;
  sort: AthleteSortOption;
  search: string;
}

export const DEFAULT_START_LIST_FILTERS: Readonly<StartListFilters> = Object.freeze({
  weightClass: '',
  club: '',
  ageGroup: '',
  adaptive: '',
  gender: '',
  wso: '',
  sort: 'alphabetical',
  search: '',
});

export function hasActiveStartListFilters(filters: StartListFilters): boolean {
  return Boolean(
    filters.weightClass ||
      filters.club ||
      filters.ageGroup ||
      filters.adaptive ||
      filters.gender ||
      filters.wso ||
      filters.sort !== 'alphabetical',
  );
}

export function applyStartListPillSelection(
  filters: StartListFilters,
  id: string,
  value: string,
): StartListFilters {
  switch (id) {
    case 'sort':
      return { ...filters, sort: isAthleteSortOption(value) ? value : 'alphabetical' };
    case 'gender':
      return { ...filters, gender: value, weightClass: '' };
    case 'ageGroup':
      return { ...filters, ageGroup: value, weightClass: '' };
    case 'adaptiveAthlete':
      return { ...filters, adaptive: value, weightClass: '' };
    case 'weightClass':
      return { ...filters, weightClass: value };
    case 'wso':
      return { ...filters, wso: value };
    default:
      return filters;
  }
}

export const ADAPTIVE_ATHLETES_FILTER = 'Adaptive Athletes';
export const NON_ADAPTIVE_ATHLETES_FILTER = 'Non-Adaptive Athletes';

export function matchesAdaptiveFilter(
  athlete: Pick<LiftResult, 'adaptive'>,
  adaptiveFilter: string,
): boolean {
  if (adaptiveFilter === ADAPTIVE_ATHLETES_FILTER) return athlete.adaptive === true;
  if (adaptiveFilter === NON_ADAPTIVE_ATHLETES_FILTER) return athlete.adaptive === false;
  return true;
}

export interface WeightClassOptionFilters {
  gender: string;
  ageGroup: string;
  adaptive: string;
}

export function buildWeightClassOptions(
  athletes: readonly LiftResult[],
  filters: WeightClassOptionFilters,
): string[] {
  const gender = filters.gender.toLowerCase();
  const weightClasses = new Set<string>();
  for (const athlete of athletes) {
    if (gender && athlete.gender.toLowerCase() !== gender) continue;
    if (filters.ageGroup && getAgeCategory(athlete.age) !== filters.ageGroup) continue;
    if (!matchesAdaptiveFilter(athlete, filters.adaptive)) continue;
    for (const weightClass of parseWeightClasses(athlete.weightClass)) {
      weightClasses.add(weightClass);
    }
  }
  return Array.from(weightClasses).sort(sortWeightClasses);
}

export const AGE_GROUP_OPTIONS: readonly string[] = [
  'U13',
  'U15',
  'U17',
  'Junior',
  'Senior',
  'Masters 35',
  'Masters 40',
  'Masters 45',
  'Masters 50',
  'Masters 55',
  'Masters 60',
  'Masters 65',
  'Masters 70',
  'Masters 75',
  'Masters 80',
  'Masters 85',
  'Masters 90+',
];

export function buildAgeGroupOptions(athletes: readonly LiftResult[]): string[] {
  const present = new Set(athletes.map((athlete) => getAgeCategory(athlete.age)));
  return AGE_GROUP_OPTIONS.filter((ageGroup) => present.has(ageGroup));
}

export function buildWsoOptions(athletes: readonly LiftResult[]): string[] {
  return Array.from(
    new Set(
      athletes
        .map((athlete) => athlete.wso?.trim())
        .filter((wso): wso is string => Boolean(wso)),
    ),
  ).sort(createNameComparator());
}

export interface NormalizedStartListAthlete {
  athlete: LiftResult;
  weightClasses: string[];
  ageCategory: string;
  nameLower: string;
  genderLower: string;
  wso: string;
}

export function normalizeStartListAthletes(
  athletes: readonly LiftResult[],
): NormalizedStartListAthlete[] {
  return athletes.map((athlete) => ({
    athlete,
    weightClasses: parseWeightClasses(athlete.weightClass),
    ageCategory: getAgeCategory(athlete.age),
    nameLower: foldForNameSearch(athlete.name),
    genderLower: athlete.gender.toLowerCase(),
    wso: athlete.wso?.trim() || '',
  }));
}

export function filterStartListAthletes(
  normalized: readonly NormalizedStartListAthlete[],
  filters: StartListFilters,
  starredClubs: readonly string[],
): LiftResult[] {
  const words = searchWords(filters.search);
  const gender = filters.gender.toLowerCase();
  const result: LiftResult[] = [];
  for (const { athlete, nameLower, weightClasses, ageCategory, genderLower, wso } of normalized) {
    if (filters.weightClass && !weightClasses.includes(filters.weightClass)) continue;
    if (filters.club) {
      const inClub =
        filters.club === STARRED_CLUBS_FILTER
          ? starredClubs.includes(athlete.club)
          : athlete.club === filters.club;
      if (!inClub) continue;
    }
    if (!lowerNameMatchesSearchWords(nameLower, words)) continue;
    if (filters.ageGroup && ageCategory !== filters.ageGroup) continue;
    if (!matchesAdaptiveFilter(athlete, filters.adaptive)) continue;
    if (gender && genderLower !== gender) continue;
    if (filters.wso && wso !== filters.wso) continue;
    result.push(athlete);
  }
  return result;
}

export function compareStartListAthletes(
  sort: AthleteSortOption,
  bestsByName: Readonly<Record<string, YearBests | undefined>>,
): (left: LiftResult, right: LiftResult) => number {
  const compareNames = createNameComparator();
  const byName = (a: LiftResult, b: LiftResult) => compareNames(a.name, b.name);
  if (sort === 'alphabetical') return byName;
  const valueOf = (athlete: LiftResult): number => {
    if (sort === 'entryTotal') return athlete.entryTotal || 0;
    const bests = bestsByName[athlete.name];
    if (sort === 'bestTotal') return bests?.bestTotal || 0;
    if (sort === 'bestSnatch') return bests?.bestSnatch || 0;
    return bests?.bestCJ || 0;
  };
  return (left, right) => {
    const difference = valueOf(right) - valueOf(left);
    return difference !== 0 ? difference : byName(left, right);
  };
}

export function getShareGroup(filters: Pick<StartListFilters, 'club' | 'wso'>): string {
  if (filters.club && filters.club !== STARRED_CLUBS_FILTER) return filters.club;
  return filters.wso;
}

export function buildSessionDetailsLookup(
  schedule: Schedule,
): (sessionNumber: number) => SessionDetails | null {
  const index = new Map<number, SessionDetails>();
  for (const day of schedule) {
    for (const session of day.sessions) {
      index.set(session.number, {
        date: day.fullDate,
        startTime: session.startTime,
        weighInTime: session.weighInTime,
        displayDate: day.date,
        platforms: session.platforms,
      });
    }
  }
  return (sessionNumber) => index.get(sessionNumber) ?? null;
}

export interface AthleteSessionTimes {
  date: string;
  startTime: string;
  weighInTime: string;
}

export function athleteSessionTimes(
  athlete: LiftResult,
  getSessionDetails: (sessionNumber: number) => SessionDetails | null,
): AthleteSessionTimes | null {
  const session = athlete.session;
  if (!session) return null;
  if (session.date && session.startTime) {
    return {
      date: session.date,
      startTime: session.startTime,
      weighInTime: resolveWeighInTime(session.startTime, session.weighInTime),
    };
  }
  const details = getSessionDetails(session.number);
  if (!details) return { date: session.date ?? '', startTime: '', weighInTime: '' };
  const platform = details.platforms.find((p) => isSamePlatform(p.platform, session.platform));
  return { date: details.date, ...platformSessionTimes(details, platform) };
}

export function athleteSessionLinkParams(
  athlete: LiftResult,
  times: AthleteSessionTimes | null,
  meet: string | null,
): Record<string, string> | null {
  const session = athlete.session;
  if (!session) return null;
  const params: Record<string, string> = {
    id: `session-${session.number}-${session.platform}`,
    sessionNumber: String(session.number),
    platform: session.platform,
    athleteName: athlete.name,
  };
  if (athlete.memberId) params.athleteMemberId = athlete.memberId;
  if (athlete.weightClass) params.weightClass = athlete.weightClass;
  if (meet) params.meet = meet;
  if (times?.date) params.date = times.date;
  if (times?.startTime) params.startTime = times.startTime;
  if (times?.weighInTime) params.weighInTime = times.weighInTime;
  return params;
}

export function athleteSessionHref(
  athlete: LiftResult,
  getSessionDetails: (sessionNumber: number) => SessionDetails | null,
  meet: string | null,
): Href | null {
  const times = athleteSessionTimes(athlete, getSessionDetails);
  const params = athleteSessionLinkParams(athlete, times, meet);
  return params ? { pathname: '/shared-screens/schedule-details', params } : null;
}

export function athleteSessionDateLabel(
  athlete: LiftResult,
  getSessionDetails: (sessionNumber: number) => SessionDetails | null,
  meetZone: MeetZone | null,
): string | null {
  const session = athlete.session;
  if (!session) return null;
  const details = getSessionDetails(session.number);
  if (session.displayDate == null && !details) return null;
  const date = formatSessionDisplayDate(
    session.displayDate ?? details?.displayDate,
    session.date ?? details?.date,
  );
  const times = athleteSessionTimes(athlete, getSessionDetails);
  const zoneLabel = meetTimeZoneLabel(meetZone, times?.date);
  const time = times?.startTime
    ? [times.startTime, zoneLabel].filter(Boolean).join(' ')
    : 'TBD';
  return [date, time].filter(Boolean).join(' • ');
}
