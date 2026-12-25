import type { Gender } from '../../../lib/gender';
import { RECORD_PROVINCES } from '../../../lib/wsoSources';
import type { Sheet } from '../../../lib/xlsx';
import { mastersGroup } from '../wchMastersRecords';
import { GENDERS, NATIONAL_AGES } from '../wchRecords';
import { provincialMasters, regionalTable, requireSections } from '../regionalRecords';
import { squash } from '../../../lib/normalize';

const SK = RECORD_PROVINCES.SK;
const QC = RECORD_PROVINCES.QC;

export function parseSkRecords(sheets: readonly Sheet[], group: Gender | 'Masters') {
  const table = regionalTable(SK, 'givenFirst');
  const masters = group === 'Masters';
  const sections = new Set<string>();
  const expected = masters ? ['Mens', 'Ladies'] : [...NATIONAL_AGES, 'Youth'];
  for (const sheet of sheets) {
    const tab = sheet.name.replace(/['’]/g, '').trim();
    const section = expected.find((name) => name.toLowerCase() === tab.toLowerCase());
    if (!section) continue;
    const gender = masters ? (section === 'Mens' ? 'Men' : 'Women') : group;
    const [labels, ...rows] = sheet.rows;
    const headers = labels?.map((c) => squash(String(c)));
    const offset = masters ? 2 : 1;
    const mark = masters ? 6 : 4;
    if (
      !headers ||
      (headers[0] !== 'Weight Class' && headers[0] !== '') ||
      headers[offset] !== 'The Lifts' ||
      headers[offset + 1] !== 'Surname' ||
      !headers[mark]?.startsWith('Record') ||
      headers[mark + 1] !== 'Date'
    )
      throw new Error(`unexpected ${SK} ${section} record columns`);
    let weightClass = '';
    let band = '';
    for (const row of rows) {
      if (row.length < 2 || !row.some((cell) => squash(String(cell)))) continue;
      const cell = (index: number) => squash(String(row[index] ?? ''));
      if (!cell(offset) && !cell(mark)) continue;
      if (cell(0)) {
        weightClass = cell(0);
        if (masters) band = cell(1);
      }
      const ageCategory = masters ? provincialMasters(gender, band).ageCategory : section;
      const surname = cell(offset + 1);
      const given = cell(offset + 2);
      const threshold = /^(?:min[ui]mum threshold|entry level)$/i.test(squash(`${surname} ${given}`));
      table.add({ gender, ageCategory, weightClass, lift: cell(offset), value: row[mark], name: threshold ? 'Standard' : `${given} ${surname}`, date: row[mark + 1] });
      sections.add(section);
    }
  }
  requireSections(sections, expected, SK);
  return table.records();
}

export function parseQcMasters(sheets: readonly Sheet[]) {
  const sheet = sheets.find(({ name }) => name === 'Records');
  if (!sheet) throw new Error('missing Québec Masters records sheet');
  const table = regionalTable(QC);
  const sections = new Set<string>();
  for (const row of sheet.rows) {
    if (row[0] !== 'QCM') continue;
    const cell = (index: number) => squash(String(row[index] ?? ''));
    const group = mastersGroup(cell(2));
    if (!group || (group.gender === 'Men' ? 'Hommes' : 'Femmes') !== cell(3)) throw new Error(`unrecognized ${QC} group ${cell(2)} ${cell(3)}`);
    table.add({ ...group, weightClass: cell(4), lift: cell(5), value: row[6], name: cell(7), date: row[9], location: [cell(11), cell(10)].filter(Boolean).join(', ') });
    sections.add(group.gender);
  }
  requireSections(sections, GENDERS, QC);
  return table.records();
}
