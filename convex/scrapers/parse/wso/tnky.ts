import { genderWordPattern } from '../../../lib/gender';
import { parseCsv } from '../../lib/csv';
import { recordHolder } from '../holder';
import { blankRecord, intOrNull, plusLast, setLift, type LiftName, type SheetTab, type WsoRecord } from './common';

export const TNKY_SHEET_ID = '1LojCwOI-D3SrCYQ8GDMV3rZ7OGOwNY7r';

type Group = [age: string, gender: 'Men' | 'Women'];

export const TNKY_GROUPS: readonly Group[] = ['U11', 'U13', 'U15', 'U17', 'Junior', 'Senior', ...[35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85].map((age) => `Masters ${age}`)].flatMap(
  (age): Group[] => [
    [age, 'Men'],
    [age, 'Women'],
  ],
);

const YOUTH: Record<string, string> = { '12-13': 'U13', '14-15': 'U15', '16-17': 'U17' };

const MEN = genderWordPattern('Men', 'label');
const WOMEN = genderWordPattern('Women', 'label');

export function tnkyTabGroup(title: string): Group | null {
  const text = title.replace(/\s+/g, ' ').trim().toLowerCase();
  const gender = WOMEN.test(text) ? 'Women' : MEN.test(text) ? 'Men' : null;
  if (!gender) return null;
  if (/\byouth\b/.test(text)) {
    if (/<\s*11\b|\b11\s*(?:&|and)?\s*under\b|\bu11\b/.test(text)) return ['U11', gender];
    const youth = /\b(\d{2})\s*-\s*(\d{2})\b/.exec(text);
    const age = youth && YOUTH[`${youth[1]}-${youth[2]}`];
    return age ? [age, gender] : null;
  }
  if (/\bjuniors?\b/.test(text)) return ['Junior', gender];
  if (/\bseniors?\b/.test(text)) return ['Senior', gender];
  const masters = /\bmasters?\s+(?:wo)?men\s+(\d{2})\s*(?:-\s*\d{2}\b|\+)/.exec(text);
  if (masters) return [`Masters ${masters[1]}`, gender];
  return null;
}

export type TnkyTab = SheetTab & { age: string; gender: 'Men' | 'Women' };

export function tnkyTabs(list: readonly SheetTab[]): TnkyTab[] {
  const tabs: TnkyTab[] = [];
  const problems: string[] = [];
  for (const tab of list) {
    const group = tnkyTabGroup(tab.name);
    if (!group) continue;
    const twin = tabs.find((t) => t.age === group[0] && t.gender === group[1]);
    if (twin) problems.push(`tabs ${JSON.stringify(twin.name)} and ${JSON.stringify(tab.name)} are both ${group.join(' ')}`);
    else tabs.push({ ...tab, age: group[0], gender: group[1] });
  }
  for (const [age, gender] of TNKY_GROUPS) {
    if (!tabs.some((t) => t.age === age && t.gender === gender)) problems.push(`no visible tab for ${age} ${gender} (renamed or hidden?)`);
  }
  if (problems.length) throw new Error(problems.join('; '));
  return tabs;
}

const LIFTS: Record<string, LiftName> = { snatch: 'snatch', 'c&j': 'cj', cleanandjerk: 'cj', 'clean&jerk': 'cj', total: 'total' };

const classOf = (cell: string) => {
  const match = /^(\+?\d+\+?)\s*kg\b/i.exec(cell.trim());
  return match ? plusLast(match[1] ?? '') : null;
};

export function parseTnkyTab(csv: string, wso: string, age: string, gender: 'Men' | 'Women'): WsoRecord[] {
  const byClass = new Map<string, WsoRecord>();
  let current: WsoRecord | null = null;
  for (const row of parseCsv(csv)) {
    const cell = (column: number) => (row[column] ?? '').trim();
    const weightClass = cell(0) ? null : classOf(cell(1));
    if (weightClass) {
      current = blankRecord(wso, age, gender, weightClass);
      byClass.set(weightClass, current);
      continue;
    }
    const lift = LIFTS[cell(0).toLowerCase().replace(/\s+/g, '')];
    if (!lift) continue;
    if (!current) throw new Error(`${wso} ${age} ${gender}: a ${cell(0)} row before any class`);
    const value = intOrNull(cell(2));
    setLift(current, lift, value, recordHolder(value, cell(1), cell(3), cell(4)));
  }
  return [...byClass.values()];
}
