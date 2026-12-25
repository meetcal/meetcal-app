import { liftNamed, recordClass, type LiftName, type ReadLifts, type RecordClass } from '../lib/recordClass';
import { recordHolder } from './holder';
import { unescapeHtml } from '../lib/html';
import { isRecord, itemAt, kindOf } from '../../lib/json';
import { squash } from '../../lib/normalize';

export const IWF_PAGES = {
  Senior: 'List_of_world_records_in_Olympic_weightlifting',
  Junior: 'List_of_junior_world_records_in_Olympic_weightlifting',
  Youth: 'List_of_youth_world_records_in_Olympic_weightlifting',
} as const;

export type IwfAge = keyof typeof IWF_PAGES;

export const wikitextUrl = (page: string) =>
  `https://en.wikipedia.org/w/api.php?action=parse&page=${page}&prop=wikitext&section=1&format=json&formatversion=2`;

export function wikitextOf(body: unknown, page: string): string {
  const object = (value: unknown) => (isRecord(value) ? value : null);
  const answer = object(body);
  if (!answer) throw new Error(`Wikipedia ${page}: the response is not an object`);
  const wikitext = object(answer.parse)?.wikitext;
  if (typeof wikitext === 'string' && wikitext !== '') return wikitext;
  const info = object(answer.error)?.info;
  throw new Error(`Wikipedia ${page}: ${typeof info === 'string' ? info : wikitext === undefined ? 'no wikitext' : `wikitext is ${wikitext === '' ? 'empty' : kindOf(wikitext)}`}`);
}

export type IwfGender = 'Men' | 'Women';

export type IwfRecord = RecordClass & { ageCategory: IwfAge; gender: IwfGender };

export type IwfClass = { weightClass: string; lifts: Partial<ReadLifts> };

const IWF_CLASSES = 8;

export function iwfRecords(where: string, group: { ageCategory: IwfAge; gender: IwfGender }, classes: readonly IwfClass[]): IwfRecord[] {
  if (classes.length !== IWF_CLASSES) throw new Error(`${where}: ${classes.length} weight classes, expected ${IWF_CLASSES}`);
  return classes.map(({ weightClass, lifts: { snatch, cj, total } }) => {
    if (!/^\+?\d+kg$/.test(weightClass)) throw new Error(`${where}: unexpected class "${weightClass}"`);
    if (!snatch || !cj || !total) throw new Error(`${where} ${weightClass}: missing a lift`);
    return recordClass({ ...group, weightClass }, { snatch, cj, total });
  });
}

function cellText(line: string): string {
  return line.replace(/^\|(?:[^|[{]*\|)?/, '').trim();
}

function rowSpan(line: string): number {
  const attributes = /^\|([^|[{]*)\|/.exec(line)?.[1] ?? '';
  return Number(/rowspan\s*=\s*"?(\d+)/i.exec(attributes)?.[1] ?? 1);
}

export function wikiText(markup: string): string {
  let text = markup.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  for (let previous = ''; previous !== text; ) {
    previous = text;
    text = text.replace(/\{\{\s*(?:nowrap|nobr)\s*\|([^{}]*)\}\}/gi, '$1').replace(/\{\{[^{}]*\}\}/g, '');
  }
  text = text
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/<[^>]+>/g, '')
    .replaceAll('&nbsp;', ' ');
  return squash(unescapeHtml(text));
}

type HolderColumns = { athlete: number; date: number; meet: number; place: number };
const DEFAULT_COLUMNS: HolderColumns = { athlete: 2, date: 4, meet: 5, place: 6 };

function holderColumns(headers: string[]): HolderColumns {
  const at = (label: keyof HolderColumns) => {
    const index = headers.findIndex((header) => header.toLowerCase() === label);
    return index < 0 ? DEFAULT_COLUMNS[label] : index;
  };
  return { athlete: at('athlete'), date: at('date'), meet: at('meet'), place: at('place') };
}

export function parseIwfWikitext(wikitext: string, ageCategory: IwfAge): IwfRecord[] {
  if (!/^==\s*Current records\s*==\s*$/m.test(wikitext)) throw new Error(`${ageCategory}: no "Current records" section`);
  const records: IwfRecord[] = [];
  for (const section of wikitext.split(/^===\s*/m).slice(1)) {
    const named = /^(Men|Women)\s*===/.exec(section)?.[1];
    if (named !== 'Men' && named !== 'Women') continue;
    const gender = named;
    const classes: IwfClass[] = [];
    let current: IwfClass | null = null;
    let lift: LiftName | null = null;
    let rowStatus = '';
    let cells: string[] = [];
    const headers: string[] = [];
    let spans: { cell: string; rows: number }[] = [];
    const columns = (): string[] => {
      const row: string[] = [];
      const queue = [...cells];
      for (let column = 0; queue.length > 0 || column < spans.length; column++) {
        const span = spans[column];
        if (span && span.rows > 0) {
          row[column] = span.cell;
          span.rows -= 1;
          continue;
        }
        const cell = queue.shift();
        row[column] = cell ?? '';
        if (cell !== undefined) spans[column] = { cell, rows: rowSpan(cell) - 1 };
      }
      return row;
    };
    const endRow = () => {
      if (!current || cells.length === 0) return;
      const row = columns();
      const first = liftNamed(cellText(cells[0] ?? ''));
      if (first) {
        lift = first;
        cells = cells.slice(1);
      }
      const value = /(\d+(?:\.\d+)?)\s*(?:&nbsp;)?\s*kg/.exec(cells[0] ?? '');
      if (lift && value && rowStatus === 'ratified' && current.lifts[lift] === undefined) {
        const kilos = Math.trunc(Number(value[1]));
        const at = holderColumns(headers);
        const text = (column: number) => wikiText(cellText(row[column] ?? ''));
        current.lifts[lift] = { value: kilos, by: recordHolder(kilos, text(at.athlete), text(at.date), text(at.meet), text(at.place)) };
      }
      cells = [];
    };
    for (const line of section.split('\n')) {
      if (line.startsWith('|-') || line.startsWith('|}')) {
        endRow();
        const colour = /bgcolor\s*=\s*"?([#\w]+)/i.exec(line)?.[1]?.toUpperCase() ?? '';
        rowStatus = colour === '#CEF6F5' ? 'pending' : colour === 'PINK' ? 'rejected' : 'ratified';
        continue;
      }
      const header = /^!\s*colspan\s*=\s*"?\d+"?\s*\|(.*)$/.exec(line);
      if (header) {
        endRow();
        current = { weightClass: itemAt(header, 1).replaceAll('&nbsp;', '').replace(/\s+/g, ''), lifts: {} };
        classes.push(current);
        lift = null;
        spans = [];
        continue;
      }
      if (line.startsWith('!')) {
        for (const heading of line.slice(1).split('!!')) headers.push(wikiText(heading.replace(/^[^|[{]*\|/, '')));
        continue;
      }
      if (line.startsWith('|')) cells.push(line);
    }
    endRow();
    records.push(...iwfRecords(`${ageCategory} ${gender}`, { ageCategory, gender }, classes));
  }
  const genders = new Set(records.map((r) => r.gender));
  if (!genders.has('Men') || !genders.has('Women')) throw new Error(`${ageCategory}: expected men's and women's tables`);
  return records;
}
