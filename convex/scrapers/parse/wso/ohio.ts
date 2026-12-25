import { NO_LIFTS, liftNamed, recordClass, type ReadLifts, type WsoRecord } from '../../lib/recordClass';
import { itemAt } from '../../../lib/json';
import { parseCsv } from '../../lib/csv';
import { columnDLift } from './common';

export const OHIO_SHEET_ID = '1fX-Ft3PuLn8BCE2thhwPEXFTEUTN7yJGxWi7LMajAD8';

export const OHIO_TABS = ['Youth Women', 'Youth Men', 'Junior Women', 'Junior Men', 'Senior Women', 'Senior Men', 'Masters Women', 'Masters Men'] as const;

type OhioTab = (typeof OHIO_TABS)[number];

export const OHIO_TAB_GIDS: Record<OhioTab, string> = {
  'Youth Women': '0',
  'Youth Men': '746965671',
  'Junior Women': '1263051690',
  'Junior Men': '2144687196',
  'Senior Women': '727485978',
  'Senior Men': '1922990492',
  'Masters Women': '277965842',
  'Masters Men': '2131432096',
};

const HEADER_WORDS = new Set(['lift', 'athlete', 'team', 'weight', 'date', 'meet', 'location']);

function ageSubdivision(raw: string, category: string): string {
  const text = raw.trim();
  if (text.toLowerCase().includes('and under')) return `U${text.split(/\s+/)[0]}`;
  for (const separator of ['-', ' - ']) {
    if (!text.includes(separator)) continue;
    const parts = text.split(separator);
    if (parts.length === 2) return category === 'Masters' ? `Masters ${itemAt(parts, 0).trim()}` : `U${itemAt(parts, 1).trim()}`;
  }
  if (text.toLowerCase() === 'total') return 'Total';
  return text;
}

export function parseOhioTab(csv: string, wso: string, tab: OhioTab): WsoRecord[] {
  const category = tab.slice(0, tab.indexOf(' '));
  const gender = tab.endsWith(' Women') ? 'Women' : 'Men';
  const records: WsoRecord[] = [];
  const seen = new Set<string>();
  let age: string | null = category === 'Junior' || category === 'Senior' ? category : null;
  let weightClass: string | null = null;
  let lifts: ReadLifts = NO_LIFTS;

  const save = () => {
    if (!weightClass || !age) return;
    const key = JSON.stringify([age, weightClass]);
    if (seen.has(key)) return;
    seen.add(key);
    records.push(recordClass({ wso, ageCategory: age, gender, weightClass }, lifts));
  };

  parseCsv(csv).forEach((row, i) => {
    const first = (row[0] ?? '').trim();
    const second = (row[1] ?? '').trim();
    if (!first) return;
    const lower = first.toLowerCase();

    if (i === 0 && lower.includes('lift')) {
      if (lower.includes('and under')) {
        const digits = (lower.split('and under')[0] ?? '').trim().split(/\s+/).reverse().find((word) => /^\d+$/.test(word));
        if (digits) age = `U${digits}`;
      }
      const range = /(\d+)\s*-\s*(\d+)/.exec(first);
      if (range) age = Number(range[1]) >= 35 ? `Masters ${range[1]}` : `U${range[2]}`;
      const kg = /(\d+)\s*kg/.exec(lower);
      if (kg) weightClass = kg[1] ?? null;
      return;
    }
    if (HEADER_WORDS.has(lower)) return;

    const lift = liftNamed(first);
    if (lift) {
      lifts = { ...lifts, [lift]: columnDLift(row) };
      if (lift === 'total') {
        save();
        weightClass = null;
        lifts = NO_LIFTS;
      }
    } else if (lower.includes('kg')) {
      save();
      weightClass = first.replaceAll(' kg', '').replaceAll('kg', '').trim();
      lifts = NO_LIFTS;
    } else if (!second) {
      const parsed = ageSubdivision(first, category);
      if (parsed && parsed !== first) {
        age = parsed;
        weightClass = null;
      }
    }
  });
  save();
  return records;
}
