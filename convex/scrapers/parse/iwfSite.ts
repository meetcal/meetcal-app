import { liftNamed } from '../lib/recordClass';
import { parseHtml } from '../lib/html';
import { recordHolder } from './holder';
import { iwfRecords, type IwfAge, type IwfClass, type IwfGender, type IwfRecord } from './iwfRecords';

export const iwfSiteUrl = (age: IwfAge, gender: IwfGender) =>
  `https://iwf.sport/results/world-records/?ranking_curprog=current&ranking_agegroup=${age}&ranking_gender=${gender === 'Men' ? 'm' : 'w'}`;

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

export function parseIwfSiteHtml(html: string, ageCategory: IwfAge, gender: IwfGender): IwfRecord[] {
  const where = `iwf.sport ${ageCategory} ${gender}`;
  const list = parseHtml(html).querySelector('#ranking_list');
  if (!list) throw new Error(`${where}: no records list (still behind the bot challenge?)`);
  const classes: IwfClass[] = [];
  for (const element of list.querySelectorAll('.results__title h2, .cards > .card')) {
    if (element.tagName === 'H2') {
      classes.push({ weightClass: clean(element.text).replace(/\s+/g, ''), lifts: {} });
      continue;
    }
    if (element.classList.contains('card__legend')) continue;
    const current = classes[classes.length - 1];
    if (!current) throw new Error(`${where}: a record before any weight class`);
    for (const label of element.querySelectorAll('.only__mobile')) label.remove();
    const cells = element.querySelectorAll('p').map((p) => clean(p.text));
    if (cells.length !== 6) throw new Error(`${where} ${current.weightClass}: a record with ${cells.length} cells, expected 6`);
    const [liftName = '', value = '', athlete = '', , , event = ''] = cells;
    const lift = liftNamed(liftName);
    const kg = /^(\d+) kg$/.exec(value);
    if (!lift || !kg) throw new Error(`${where} ${current.weightClass}: unreadable record "${liftName}: ${value}"`);
    if (current.lifts[lift]) throw new Error(`${where} ${current.weightClass}: ${liftName} listed twice`);
    const [date, ...place] = event.split(' - ');
    const standard = recordHolder(Number(kg[1]), athlete)?.name === 'Standard';
    const by = standard ? { name: 'Standard' } : recordHolder(Number(kg[1]), athlete, date, place.join(' - '));
    current.lifts[lift] = { value: Number(kg[1]), by };
  }
  return iwfRecords(where, { ageCategory, gender }, classes);
}
