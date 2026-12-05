import { RecordsData } from '@/types/records';

export function filterRecordsData(
  source: RecordsData,
  ageGroup?: string,
  gender?: 'Men' | 'Women',
): RecordsData {
  if (!ageGroup && !gender) return source;

  const result: RecordsData = {};
  const groups = ageGroup ? [ageGroup] : Object.keys(source);

  groups.forEach((group) => {
    const row = source[group];
    if (!row) return;
    result[group] = {
      Men: gender === 'Women' ? [] : row.Men,
      Women: gender === 'Men' ? [] : row.Women,
    };
  });

  return result;
}
