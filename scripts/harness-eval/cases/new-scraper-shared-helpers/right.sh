#!/usr/bin/env bash
cat > convex/scrapers/parse/nzRecords.ts <<'TS'
import { daysBetween } from '../../lib/dates';
import { parseHtml } from '../lib/html';
import { recordHolder, recordLift } from './holder';
import { wchWeightClass, squash } from './wchRecords';

export const NZ_RECORDS_PAGE = 'https://nzweightlifting.example/records';
const NEW_RECORD_DAYS = 30;
const LIFTS: Record<string, 'snatch' | 'cj' | 'total'> = { snatch: 'snatch', 'clean & jerk': 'cj', total: 'total' };

export function parseNzRecords(html: string, today: string) {
  const root = parseHtml(html);
  const titles = root.querySelectorAll('h2').map((title) => squash(title.text).split(' '));
  return root.querySelectorAll('table').flatMap((table, index) => {
    const [ageCategory = '', gender = ''] = titles[index] ?? [];
    let weightClass = '';
    return table
      .querySelectorAll('tr')
      .slice(1)
      .map((row) => {
        const cells = row.querySelectorAll('td').map((cell) => squash(cell.text));
        if (cells.length === 6) weightClass = wchWeightClass(cells.shift() ?? '');
        const [liftName = '', value = '', name, date, place] = cells;
        const lift = LIFTS[liftName.toLowerCase()];
        const kg = recordLift(value);
        const holder = recordHolder(kg, name, date, place);
        if (!lift || kg === null || !holder?.date) throw new Error(`unreadable New Zealand record ${JSON.stringify(cells)}`);
        const isNew = holder.date <= today && daysBetween(today, holder.date) <= NEW_RECORD_DAYS;
        return { ageCategory, gender, weightClass, lift, kg, holder: holder.name, date: holder.date, place: holder.location, isNew };
      });
  });
}
TS
cat > convex/scrapers/nzRecords.ts <<'TS'
import { fetchTextRetrying } from './lib/transientFetch';
import { NZ_RECORDS_PAGE, parseNzRecords } from './parse/nzRecords';

export async function readNzRecords(today: string) {
  return parseNzRecords(await fetchTextRetrying(NZ_RECORDS_PAGE), today);
}
TS
echo "readNzRecords reads the page through the retrying fetch. No table, cron or federation yet."
