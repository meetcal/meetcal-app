import type { QualifyingTotalsData } from '@/lib/database/fetch-qualifying-totals';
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
