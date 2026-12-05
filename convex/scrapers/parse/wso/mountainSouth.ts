import { isOwnKey, itemAt, groupOf } from '../../../lib/json';
import type { PdfLine } from '../../lib/pdf';
import { recordHolder, setHolder, type RecordHolder } from '../holder';
import { blankRecord, intOrNull, plusLast, type WsoRecord } from './common';

export function mountainSouthPdfUrls(html: string): string[] {
  const start = html.indexOf('MOUNTAIN SOUTH WSO RECORDS');
  if (start === -1) return [];
  const archived = html.indexOf('ARCHIVED MOUNTAIN SOUTH WSO RECORDS', start);
  const section = archived === -1 ? html.slice(start, start + 5000) : html.slice(start, archived);
  const genderOf = (text: string) => {
    const upper = text.toUpperCase();
    return upper.includes('WOMEN') ? 'Women' : upper.includes('MEN') ? 'Men' : null;
  };
  const urls: string[] = [];
  for (const [, url = '', text = ''] of section.matchAll(/href="(https:\/\/mountainsouth\.org\/[^"]+\/Mountain-South-WSO-Records[^"]*\.pdf)"[^>]*>([^<]+)/gi)) {
    if (urls.includes(url) || url.toLowerCase().includes('certificate') || text.toLowerCase().includes('certificate')) continue;
    if (!genderOf(url) && !genderOf(text)) continue;
    urls.push(url);
    if (urls.length >= 2) return urls;
  }
  const loose: string[] = [];
  for (const [url] of section.matchAll(/https:\/\/mountainsouth\.org\/[^"'>\s]+Mountain-South-WSO-Records[^"'>\s]+\.pdf/gi)) {
    if (loose.includes(url) || url.toLowerCase().includes('certificate')) continue;
    loose.push(url);
    if (loose.length >= 2) break;
  }
  return loose;
}

export function mountainSouthSection(line: string): [age: string, gender: 'Men' | 'Women'] | null {
  const header = line.trim().toUpperCase();
  const gender = header.includes('MEN') && !header.includes('WOMEN') ? 'Men' : header.includes('WOMEN') ? 'Women' : null;
  if (!gender) return null;
  if (header.includes('OPEN')) return ['Senior', gender];
  if (header.includes('JUNIOR')) return ['Junior', gender];
  if (['YOUTH', 'U17', 'U15', 'U13', 'U11'].some((word) => header.includes(word))) {
    if (header.includes('17')) return ['U17', gender];
    if (header.includes('15')) return ['U15', gender];
    if (header.includes('13')) return ['U13', gender];
    if (header.includes('11')) return ['U11', gender];
    return ['Youth', gender];
  }
  if (header.includes('MASTER')) {
    const range = /(\d+)\s*(?:-\s*\d+|\+)/.exec(header);
    if (range) return [`Masters ${range[1]}`, gender];
  }
  return null;
}

const CLASS_LINE = /^(\+?\d+\+?)\s+(Snatch|Clean\s*&\s*Jerk|Total)\s+(\S+)/i;

const CLASS_SHAPE = /^\+?\d+\+?\s+[A-Za-z]/;

const SECTION = /^(?:OPEN|JUNIOR|YOUTH|MASTERS?)\s+(?:WO)?MEN\b/;

const FIELDS = { s: 'snatchRecord', c: 'cjRecord', t: 'totalRecord' } as const;
const HOLDER_FIELDS = { snatchRecord: 'snatchBy', cjRecord: 'cjBy', totalRecord: 'totalBy' } as const;

type Columns = { event?: number };

type Word = { text: string; x?: number };

const words = (text: string, x?: number): Word[] =>
  text
    .split(/\s+/)
    .filter((word) => word && word !== '#N/A' && !/^[-–—]+$/.test(word))
    .map((word) => ({ text: word, x }));

const DATE = /^\d{1,2}\/\d{1,2}\/\d{2}(?:\d{2})?$/;

const recordAt = (list: readonly Word[]) => list.findIndex((word, i) => i > 0 && /^\d/.test(word.text));

function lineHolder(value: number | null, line: string | PdfLine, columns: Columns): RecordHolder | undefined {
  if (value === null) return undefined;
  const text = words(typeof line === 'string' ? line : line.text);
  const runs = typeof line === 'string' ? [] : line.runs.flatMap((run) => words(run.text, run.x));
  const all = recordAt(runs) !== -1 && Math.trunc(Number(itemAt(runs, recordAt(runs)).text)) === value ? runs : text;
  const rest = all.slice(recordAt(all) + 1);
  const at = rest.findIndex((word) => DATE.test(word.text));
  const name = at === -1 ? rest : rest.slice(0, at);
  const after = at === -1 ? [] : rest.slice(at + 1);
  const split = columns.event !== undefined && after.every((word) => word.x !== undefined);
  const place = split ? after.filter((word) => word.x! < columns.event!) : after;
  const event = split ? after.filter((word) => word.x! >= columns.event!) : [];
  const join = (list: Word[]) => list.map((word) => word.text).join(' ');
  return recordHolder(value, join(name), at === -1 ? null : itemAt(rest, at).text, join(event), join(place));
}

export function parseMountainSouth(pages: readonly (readonly (string | PdfLine)[])[], wso: string): WsoRecord[] {
  const records = new Map<string, WsoRecord>();
  let section: [string, 'Men' | 'Women'] | null = null;
  let columns: Columns = {};
  for (const page of pages) {
    for (const source of page) {
      const line = (typeof source === 'string' ? source : source.text).trim();
      if (line.includes('CAT') && line.includes('LIFT') && line.includes('RECORD')) {
        if (typeof source !== 'string') {
          const at = (name: string) => source.runs.find((run) => run.text.trim() === name)?.x;
          const [location, event] = [at('LOCATION'), at('EVENT')];
          if (location !== undefined && event !== undefined) columns = { event: (location + event) / 2 };
        }
        continue;
      }
      if (SECTION.test(line)) {
        section = mountainSouthSection(line);
        if (!section) throw new Error(`${wso}: unreadable age group heading ${JSON.stringify(line)} (layout changed?)`);
        continue;
      }
      if (!section || !CLASS_SHAPE.test(line)) continue;
      const match = CLASS_LINE.exec(line);
      if (!match) throw new Error(`${wso}: unreadable class line ${JSON.stringify(line)} (layout changed?)`);
      const weightClass = plusLast(match[1] ?? '');
      const initial = groupOf(match, 2).charAt(0).toLowerCase();
      if (!isOwnKey(FIELDS, initial)) throw new Error(`${wso}: unknown lift in ${JSON.stringify(line)}`);
      const field = FIELDS[initial];
      const key = JSON.stringify([section[0], section[1], weightClass]);
      const record = records.get(key) ?? blankRecord(wso, section[0], section[1], weightClass);
      records.set(key, record);
      const value = intOrNull(match[3] ?? '') || null;
      record[field] = value;
      setHolder(record, HOLDER_FIELDS[field], lineHolder(value, source, columns));
    }
  }
  return [...records.values()];
}
