import type { IntlRanking } from '@/lib/database/fetchIntlRankings';
import { pickOption, rankingAgeCategories, rankingGenders } from '@/lib/comp-data-filters';
import type { RankingsFilters } from '@/types/rankings';

const PREFERRED_AGE_CATEGORY = 'Senior';
const PREFERRED_GENDER = 'Men';

export function computeDefaultRankingFilters(
  rankings: readonly IntlRanking[],
): RankingsFilters {
  const meet = rankings[0]?.meet ?? '';
  const ageCategory = pickOption('', rankingAgeCategories(rankings, meet), PREFERRED_AGE_CATEGORY);
  const genders: string[] = rankingGenders(
    rankings.filter((ranking) => ranking.meet === meet && ranking.ageCategory === ageCategory),
  );
  return { meet, ageCategory, gender: pickOption('', genders, PREFERRED_GENDER) };
}

export function filterIntlRankings(
  rankings: readonly IntlRanking[],
  filters: Readonly<Record<string, string | undefined>>,
): IntlRanking[] {
  return rankings
    .filter(
      (r) =>
        (!filters.meet || r.meet === filters.meet) &&
        (!filters.ageCategory || r.ageCategory === filters.ageCategory) &&
        (!filters.gender || r.gender === filters.gender),
    )
    .sort(
      (a, b) =>
        (a.ranking ?? Number.MAX_SAFE_INTEGER) -
        (b.ranking ?? Number.MAX_SAFE_INTEGER),
    );
}
