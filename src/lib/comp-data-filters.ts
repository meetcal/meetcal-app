import type { QualifyingTotalCategories, QualifyingTotalsData } from '@/lib/database/fetch-qualifying-totals';
import type { IntlRanking } from '@/lib/database/fetchIntlRankings';
import { formatAgeGroupLabel, sortAgeGroups } from '@/lib/sortAgeGroups';
import type { FilterOption, FilterSection } from '@/types/filters';
import type { StandardsData } from '@/types/standards';

type FilterValues = Readonly<Record<string, string | undefined>>;

export type StandardsRow = StandardsData[string][string][number];

export function selectStandards(
  data: StandardsData,
  filters: FilterValues,
): StandardsRow[] {
  const { ageGroup, gender } = filters;
  if (!ageGroup || !gender) return [];
  return data[ageGroup]?.[gender] ?? [];
}

export type QualifyingTotalRow = { bodyweightDivision: string; qt: number };

export function selectQualifyingTotals(
  data: QualifyingTotalsData,
  filters: FilterValues,
): QualifyingTotalRow[] {
  const { event, ageGroup, gender } = filters;
  if (!event || !ageGroup || (gender !== 'Men' && gender !== 'Women')) return [];
  const genderData = data[event]?.[ageGroup]?.[gender];
  if (!genderData) return [];
  return Object.entries(genderData).map(([bodyweightDivision, qt]) => ({
    bodyweightDivision,
    qt,
  }));
}

const EVENT_YEAR = /^(\d{4}) /;

export function sortQualifyingEvents(events: readonly string[]): string[] {
  const year = (event: string) => Number(EVENT_YEAR.exec(event)?.[1] ?? 0);
  return [...events].sort(
    (a, b) => year(b) - year(a) || a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

export function defaultQualifyingEvent(events: readonly string[]): string {
  const sorted = sortQualifyingEvents(events);
  return (
    sorted.find((event) => /^\d{4} Nationals$/.test(event)) ??
    sorted.find((event) => event === 'Nationals') ??
    sorted[0] ??
    ''
  );
}

export function pickOption<T extends string>(current: T, options: readonly T[], preferred?: T): T {
  if (options.includes(current)) return current;
  if (preferred && options.includes(preferred)) return preferred;
  return options[0] ?? current;
}

function filterOptions(values: readonly string[], label?: (value: string) => string): FilterOption[] {
  return values.map((value) => ({ value, label: label ? label(value) : value }));
}

export function ageGroupOptions(ageGroups: readonly string[]): FilterOption[] {
  return filterOptions(ageGroups, formatAgeGroupLabel);
}

function distinctNames<T extends string>(values: readonly T[]): T[] {
  return Array.from(new Set(values))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export const GENDER_SECTION: FilterSection = {
  id: 'gender',
  title: 'Gender',
  options: filterOptions(['Men', 'Women']),
};

export const STANDARDS_FILTER_SECTIONS: FilterSection[] = [
  { ...GENDER_SECTION, options: GENDER_SECTION.options.map(({ value, label }) => ({ value: value.toLowerCase(), label })) },
  { id: 'ageGroup', title: 'Age Group', options: ageGroupOptions(['u15', 'youth', 'junior', 'senior']) },
];

export function qualifyingAgeGroups(categories: QualifyingTotalCategories, event: string): string[] {
  return sortAgeGroups(categories.ageGroupsByEvent[event] ?? []);
}

export function qualifyingTotalsFilterSections(categories: QualifyingTotalCategories, event: string): FilterSection[] {
  return [
    { id: 'event', title: 'Event', options: filterOptions(sortQualifyingEvents(categories.events)) },
    GENDER_SECTION,
    {
      id: 'ageGroup',
      title: 'Age Group',
      options: ageGroupOptions(qualifyingAgeGroups(categories, event)),
      dependsOn: ['event'],
    },
  ];
}

export function rankingMeets(rankings: readonly IntlRanking[]): string[] {
  return distinctNames(rankings.map((ranking) => ranking.meet));
}

export function rankingGenders(rankings: readonly IntlRanking[]): IntlRanking['gender'][] {
  return distinctNames(rankings.map((ranking) => ranking.gender));
}

export function rankingAgeCategories(rankings: readonly IntlRanking[], meet: string): string[] {
  const inMeet = rankings.filter((ranking) => !meet || ranking.meet === meet);
  return sortAgeGroups(distinctNames(inMeet.map((ranking) => ranking.ageCategory)));
}

export function intlRankingsFilterSections(rankings: readonly IntlRanking[], meet: string): FilterSection[] {
  return [
    { id: 'meet', title: 'Meet', options: filterOptions(rankingMeets(rankings)) },
    {
      id: 'ageCategory',
      title: 'Age Category',
      options: filterOptions(rankingAgeCategories(rankings, meet)),
      dependsOn: ['meet'],
    },
    { id: 'gender', title: 'Gender', options: filterOptions(rankingGenders(rankings)) },
  ];
}
