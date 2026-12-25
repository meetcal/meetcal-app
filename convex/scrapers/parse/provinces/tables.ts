import { RECORD_PROVINCES } from '../../../lib/wsoSources';
import { parseHtml } from '../../lib/html';
import { parseCsv } from '../../lib/csv';
import { GENDERS, NATIONAL_AGES } from '../wchRecords';
import { WCHM_AGES } from '../wchMastersRecords';
import { provincialMasters, regionalTable, requireSections } from '../regionalRecords';
import { squash } from '../../../lib/normalize';

const BC = RECORD_PROVINCES.BC;
const NS = RECORD_PROVINCES.NS;
const REGULAR = [...NATIONAL_AGES, 'Youth'];

export function parseBcRecords(html: string) {
  const table = regionalTable(BC);
  const sections = new Set<string>();
  for (const panel of parseHtml(html).querySelectorAll('.tabs-panel')) {
    const id = panel.getAttribute('id') ?? '';
    const regular = /^(womens|mens)-(senior|junior|youth)$/.exec(id);
    const masters = /^age(\d{2})(\d{2})?$/.exec(id);
    if (!regular && !masters) continue;
    let title = '';
    for (const part of panel.querySelectorAll('h3, table')) {
      if (part.tagName === 'H3') {
        title = squash(part.text);
        continue;
      }
      const sex = regular?.[1] ?? /^(women|men)['’]s records$/i.exec(title)?.[1]?.toLowerCase();
      if (!sex) throw new Error(`missing gender in ${BC} ${id}`);
      const gender = sex.startsWith('w') ? 'Women' : 'Men';
      let ageCategory = masters
        ? provincialMasters(gender, [masters[1], masters[2]].filter(Boolean).join('-')).ageCategory
        : REGULAR.find((age) => age.toLowerCase() === regular?.[2]);
      if (!ageCategory) throw new Error(`unrecognized ${BC} group ${id}`);
      const [header, ...rows] = part.querySelectorAll('tr').map((row) => row.querySelectorAll('th,td').map((cell) => squash(cell.text)));
      if (header?.[0] !== 'Weight Class' || header[1] !== 'Name' || header[3] !== 'Record' || !header.includes('Date')) throw new Error(`unexpected ${BC} record columns`);
      let weightClass = '';
      for (const cells of rows) {
        const [lift = '', name = '', , value] = cells;
        if (cells.every((cell) => !cell)) continue;
        const band = /^(\d{2}(?:-\d{2}|\+)) Age Group:?$/i.exec(lift)?.[1];
        if (band) {
          ageCategory = provincialMasters(gender, band).ageCategory;
          sections.add(`${gender} ${ageCategory}`);
          weightClass = '';
        } else if (/kg$/i.test(lift)) {
          weightClass = lift;
        } else {
          table.add({ gender, ageCategory, weightClass, lift, name, value, date: cells[header.indexOf('Date')], location: cells[header.indexOf('Location')] });
          sections.add(`${gender} ${ageCategory}`);
        }
      }
    }
  }
  const ages = [...REGULAR, ...WCHM_AGES.filter((age) => age >= 35 && age <= 90).map((age) => `Masters ${age}`)];
  requireSections(
    sections,
    GENDERS.flatMap((gender) => ages.map((age) => `${gender} ${age}`)),
    BC,
  );
  return table.records();
}

export function parseNsRecords(csv: string) {
  const [header, ...rows] = parseCsv(csv);
  if (header?.slice(0, 12).join('|') !== 'AgeGroup|M/F|ageLow|ageUpper|bwUpper|Lift|Record|Name|Nation|Date|Place|Event') throw new Error(`unexpected ${NS} record columns`);
  const table = regionalTable(NS);
  const sections = new Set<string>();
  for (const row of rows) {
    if (!row.some((cell) => cell.trim())) continue;
    const [code = '', marker, , , weightClass = '', lift = '', value, name = '', , date, place, event] = row.map(squash);
    if (marker !== 'F' && marker !== 'M') throw new Error(`unrecognized ${NS} gender ${marker}`);
    const gender = marker === 'F' ? 'Women' : 'Men';
    const age = REGULAR.find((age) => age.toUpperCase() === code);
    if (!age && !code.startsWith(marker)) throw new Error(`unexpected ${NS} group ${code}`);
    const ageCategory = age ?? provincialMasters(gender, code.slice(1)).ageCategory;
    table.add({ gender, ageCategory, weightClass, lift, value, name, date, location: [event, place].filter(Boolean).join(', ') });
    sections.add(`${gender} ${ageCategory}`);
  }
  requireSections(
    sections,
    GENDERS.flatMap((gender) => ['Senior', 'Youth', 'Masters 30'].map((age) => `${gender} ${age}`)),
    NS,
  );
  return table.records();
}
