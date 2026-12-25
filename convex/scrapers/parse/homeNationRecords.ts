import type { WsoRecord } from '../lib/recordClass';
import type { Cell, Sheet } from '../../lib/xlsx';
import { recordDate } from './holder';
import { regionalTable, requireSections } from './regionalRecords';
import { mastersGroup } from './wchMastersRecords';
import { GENDERS } from './wchRecords';
import { squash } from '../../lib/normalize';

const LIFTS = ['Snatch', 'Clean & Jerk', 'Total'];
const SCOTTISH_TABS = ['Senior', 'Under 23', 'Junior', 'Under 18', 'Youth', 'Under 16', 'Under 15', 'Under 14'];
const cell = (value: Cell | undefined) => squash(String(value ?? ''));

function britishTable(nation: string) {
  const table = regionalTable(nation, 'givenFirst');
  function add(mark: Parameters<typeof table.add>[0]) {
    if (!mark.name || !LIFTS.includes(mark.lift) || !Number.isSafeInteger(Number(mark.value)) || Number(mark.value) <= 0)
      throw new Error('unreadable ' + nation + ' record');
    if (/^(?:Welsh|WLS|NIWL) standard$/i.test(mark.name)) table.add({ ...mark, name: 'Standard', date: undefined, location: '' });
    else table.add(mark);
  }
  function records(): WsoRecord[] {
    const records = table.records();
    if (records.some((r) => !r.snatchBy || !r.cjBy || !r.totalBy)) throw new Error('incomplete record class in ' + nation);
    return records;
  }
  return { add, records };
}

export function parseWelshRecords(lines: string[], group: { gender: string; ageCategory: string }) {
  const table = britishTable('Wales');
  const title = group.ageCategory.toUpperCase().replace(/^U/, 'UNDER ') + ' - ' + (group.gender === 'Women' ? 'FEMALE' : 'MALE');
  if (!lines.some((line) => squash(line) === title)) throw new Error('wrong Welsh record book for ' + title);
  let weightClass = '';
  for (const line of lines.map(squash)) {
    const category = /^(\d+\+?)\s*kg Category$/i.exec(line);
    if (category) {
      weightClass = category[1] ?? '';
      continue;
    }
    const mark = /^(.+?) (Snatch|Clean and Jerk|Total) (\d+)(?: (.+?) (\d+)(?:st|nd|rd|th)? (\w+) (\d{4}))?$/.exec(line);
    if (!mark) continue;
    const [, name, lift, value, location, day, month, year] = mark;
    const date = day && recordDate([day, month, year].join(' '));
    if (!date && name !== 'Welsh Standard') throw new Error('missing Welsh record date');
    table.add({ ...group, weightClass, name: name ?? '', value, lift: (lift ?? '').replace('and', '&'), date, location });
  }
  const records = table.records();
  if (records.length !== 8) throw new Error('expected eight Welsh classes for ' + title);
  return records;
}

function scottishWomenMasters(sheet: Sheet, table: ReturnType<typeof britishTable>) {
  let ageCategory = '';
  for (const row of sheet.rows) {
    const label = cell(row[1]);
    const age = /^F-(\d+) Female$/i.exec(label);
    if (age) {
      ageCategory = mastersGroup('W' + age[1])?.ageCategory ?? '';
      if (!ageCategory) throw new Error('unknown Scottish Masters category ' + label);
      continue;
    }
    if (!/^\d+\+?\s*kg$/i.test(label) || !row.slice(2, 8).some(Boolean)) continue;
    if (!ageCategory) throw new Error('missing Scottish Masters category');
    for (const [i, lift] of LIFTS.entries()) {
      table.add({ gender: 'Women', ageCategory, weightClass: label, lift, name: cell(row[2 + i * 2]), value: row[3 + i * 2] });
    }
  }
}

export function parseScottishRecords(sheets: readonly Sheet[], gender: 'Men' | 'Women', masters: boolean) {
  const table = britishTable('Scotland');
  if (masters && gender === 'Women') {
    const [sheet] = sheets;
    if (!sheet || sheets.length !== 1 || !sheet.rows.some((row) => row[2] === 'Snatch' && row[4] === 'Clean & Jerk' && row[6] === 'Total'))
      throw new Error('unknown Scottish Masters women columns');
    scottishWomenMasters(sheet, table);
  } else {
    for (const sheet of sheets) {
      const tab = squash(sheet.name);
      const ageCategory = masters
        ? mastersGroup(tab.replace(/^M-/, 'M'))?.ageCategory
        : SCOTTISH_TABS.find((t) => t.toLowerCase() === tab.toLowerCase())?.replace(/^Under /, 'U');
      if (!ageCategory) continue;
      const heading = cell(sheet.rows[0]?.[1]).toUpperCase();
      if (!heading.includes(gender === 'Men' ? '(MALE)' : '(FEMALE)') || !sheet.rows.some((r) => r[2] === 'Lift' && r[4] === 'Holder' && r[5] === 'Date'))
        throw new Error('wrong Scottish record sheet ' + tab);
      let weightClass = '';
      for (const row of sheet.rows) {
        const lift = cell(row[2]);
        if (!LIFTS.includes(lift)) continue;
        if (row[1]) weightClass = cell(row[1]);
        table.add({ gender, ageCategory, weightClass, lift, value: row[3], name: cell(row[4]), date: row[5], location: cell(row[7]) });
      }
    }
  }
  const records = table.records();
  const ages = masters
    ? Array.from({ length: gender === 'Men' ? 11 : 10 }, (_, i) => 'Masters ' + (35 + 5 * i))
    : SCOTTISH_TABS.map((tab) => tab.replace(/^Under /, 'U'));
  for (const age of ages) {
    if (records.filter((r) => r.ageCategory === age).length !== 8) throw new Error('incomplete Scottish records for ' + gender + ' ' + age);
  }
  return records;
}

export function parseNorthernIrelandRecords(sheets: readonly Sheet[]) {
  const sheet = sheets.find((s) => s.name === 'Records');
  if (!sheet || !sheet.rows.some((row) => row[0] === 'Federation' && row[5] === 'Lift' && row[7] === 'Athlete')) throw new Error('unknown NIWL record columns');
  const table = britishTable('Northern Ireland');
  const genders = new Set<string>();
  for (const row of sheet.rows) {
    if (row[0] !== 'NIWL') continue;
    const gender = GENDERS.find((g) => g === row[3]);
    if (!gender || row[1] !== 'NORTHERN IRELAND' || row[2] !== 'SENIOR') throw new Error('unknown Northern Ireland record group');
    table.add({
      gender,
      ageCategory: 'Senior',
      weightClass: cell(row[4]),
      lift: cell(row[5]),
      value: row[6],
      name: cell(row[7]),
      date: row[9],
      location: cell(row[10]),
    });
    genders.add(gender);
  }
  requireSections(genders, GENDERS, 'Northern Ireland');
  return table.records();
}
