import type { IntlRanking } from '@/lib/database/fetchIntlRankings';
import { sortAgeGroups } from '@/lib/sortAgeGroups';
import type { RankingsFilters } from '@/types/rankings';

const PREFERRED_AGE_CATEGORY = 'Senior';
const PREFERRED_GENDER = 'Men';

function distinct(values: readonly string[]): string[] {
  return Array.from(new Set(values)).filter(Boolean);
}

export function computeDefaultRankingFilters(
  rankings: readonly IntlRanking[],
): RankingsFilters {
  const meet = rankings[0]?.meet ?? '';
  const meetRows = rankings.filter((ranking) => ranking.meet === meet);

  const ageCategories = sortAgeGroups(
    distinct(meetRows.map((ranking) => ranking.ageCategory)),
    { includeExtended: true },
  );
  const ageCategory = ageCategories.includes(PREFERRED_AGE_CATEGORY)
    ? PREFERRED_AGE_CATEGORY
    : ageCategories[0] ?? '';

  const genders = distinct(
    meetRows
      .filter((ranking) => ranking.ageCategory === ageCategory)
      .map((ranking) => ranking.gender),
  ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  return {
    meet,
    age_category: ageCategory,
    gender: genders.includes(PREFERRED_GENDER) ? PREFERRED_GENDER : genders[0] ?? '',
  };
}

export function filterIntlRankings(
  rankings: readonly IntlRanking[],
  filters: Readonly<Record<string, string | undefined>>,
): IntlRanking[] {
  return rankings
    .filter(
      (r) =>
        (!filters.meet || r.meet === filters.meet) &&
        (!filters.age_category || r.ageCategory === filters.age_category) &&
        (!filters.gender || r.gender === filters.gender),
    )
    .sort(
      (a, b) =>
        (a.ranking ?? Number.MAX_SAFE_INTEGER) -
        (b.ranking ?? Number.MAX_SAFE_INTEGER),
    );
}
