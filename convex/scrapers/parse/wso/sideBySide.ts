import { itemAt } from '../../../lib/json';
import { parseCsv } from '../../lib/csv';
import { recordHolder } from '../holder';
import { intOrNull, type WsoRecord } from './common';

export type SideBySide = {
  womenColumn: number;
  zeroIsEmpty: boolean;
  ageFor: (section: number) => string;
  sections: boolean;
  holder: { name: number; date: number; location?: number };
};

const cell = (row: readonly string[] | undefined, column: number) => (row && row.length > column ? itemAt(row, column).trim() : '');

export function parseSideBySide(csv: string, wso: string, layout: SideBySide): WsoRecord[] {
  const rows = parseCsv(csv);
  const records: WsoRecord[] = [];
  const value = (row: readonly string[] | undefined, column: number) => {
    const text = cell(row, column);
    if (!text) return null;
    const parsed = intOrNull(text);
    return layout.zeroIsEmpty && parsed === 0 ? null : parsed;
  };
  const lastClass: Record<'Men' | 'Women', string | null> = { Men: null, Women: null };
  let section = 0;

  rows.forEach((row, i) => {
    if (row.length < 10) return;
    const womenLift = cell(row, layout.womenColumn + 1);
    if (layout.sections && cell(row, 1) === 'Lift' && womenLift === 'Lift' && !cell(row, 0) && i > 5) {
      section += 1;
      lastClass.Men = null;
      lastClass.Women = null;
      return;
    }
    if (cell(row, 1) !== 'Snatch' && womenLift !== 'Snatch') return;
    const age = layout.ageFor(section);
    for (const [gender, column] of [
      ['Men', 0],
      ['Women', layout.womenColumn],
    ] as const) {
      let weightClass = cell(row, column);
      if (!weightClass) {
        if (!lastClass[gender]) continue;
        weightClass = `${lastClass[gender]}+`;
      }
      const liftOf = (liftRow: readonly string[] | undefined) => {
        const lift = value(liftRow, column + 2);
        const { name, date, location } = layout.holder;
        const place = location === undefined ? undefined : cell(liftRow, column + location);
        return { lift, by: recordHolder(lift, cell(liftRow, column + name), cell(liftRow, column + date), place) };
      };
      const [snatch, cj, total] = [liftOf(row), liftOf(rows[i + 1]), liftOf(rows[i + 2])];
      const record: WsoRecord = {
        wso,
        ageCategory: age,
        gender,
        weightClass: weightClass,
        snatchRecord: snatch.lift,
        cjRecord: cj.lift,
        totalRecord: total.lift,
      };
      if (snatch.by) record.snatchBy = snatch.by;
      if (cj.by) record.cjBy = cj.by;
      if (total.by) record.totalBy = total.by;
      records.push(record);
      if (!weightClass.endsWith('+')) lastClass[gender] = weightClass;
    }
  });
  return records;
}

export const floridaLayout = (age: string): SideBySide => ({ womenColumn: 6, zeroIsEmpty: true, ageFor: () => age, sections: false, holder: { name: 3, date: 4 } });

const CAROLINA_MASTERS = [35, 40, 45, 50, 55, 60, 65, 70, 75];

export const carolinaLayout = (tab: 'Youth' | 'Junior' | 'Senior' | 'Masters'): SideBySide => ({
  womenColumn: 8,
  zeroIsEmpty: false,
  sections: true,
  holder: { name: 3, date: 5, location: 6 },
  ageFor: (section) => {
    if (tab === 'Youth') return section === 0 ? 'U13' : section === 1 ? 'U15' : 'U17';
    if (tab === 'Masters') return `Masters ${CAROLINA_MASTERS[Math.min(section, CAROLINA_MASTERS.length - 1)]}`;
    return tab;
  },
});
