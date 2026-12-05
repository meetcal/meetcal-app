import { recordHolder, setHolder, type RecordHolder } from './holder';
import { pyInt } from '../lib/numbers';
import { parseHtml, type HTMLElement } from '../lib/html';
import { absoluteUrl } from '../lib/http';

export type UsawRecord = {
  recordType: 'USAW';
  ageCategory: string;
  gender: string;
  weightClass: string;
  snatchRecord: number;
  cjRecord: number;
  totalRecord: number;
  snatchBy?: RecordHolder;
  cjBy?: RecordHolder;
  totalBy?: RecordHolder;
};

function isCurrentRecordsText(text: string): boolean {
  return text.includes('American Records') && !text.includes('Former') && !text.includes('Prior');
}

export function findRecordsPdfUrl(html: string, pageUrl: string): string | null {
  const root = parseHtml(html);
  const links = root.querySelectorAll('a[href]');
  for (const link of links) {
    if (!link.text.trim().toLowerCase().startsWith('view')) continue;
    let found = false;
    let parent: HTMLElement | null = link.parentNode;
    for (let level = 0; level < 5 && parent; level++) {
      if (parent.text.includes('American Records')) {
        if (isCurrentRecordsText(parent.text)) found = true;
        if (found) break;
      }
      parent = parent.parentNode;
    }
    if (!found) {
      let sibling = link.previousElementSibling;
      for (let i = 0; i < 3 && sibling; i++) {
        if (sibling.text.includes('American Records') && isCurrentRecordsText(sibling.text)) {
          found = true;
          break;
        }
        sibling = sibling.previousElementSibling;
      }
    }
    if (found) return absoluteUrl(link.getAttribute('href') ?? '', pageUrl);
  }
  for (const link of links) {
    const href = link.getAttribute('href') ?? '';
    if (!href.toLowerCase().includes('.pdf')) continue;
    let text = '';
    let parent: HTMLElement | null = link.parentNode;
    for (let i = 0; i < 3 && parent; i++) {
      text += ` ${parent.text}`;
      parent = parent.parentNode;
    }
    if (isCurrentRecordsText(text)) return absoluteUrl(href, pageUrl);
  }
  return null;
}

export function formatWeightClass(raw: string): string | null {
  let value = raw.replaceAll('$', '').trim();
  if (!value) return null;
  if (value.includes('>') || value.includes('+')) {
    const digits = /(\d+)/.exec(value.replace('kg', ''));
    if (digits) return `${digits[1]}+kg`;
  }
  value = value.replace('kg', '').trim();
  return /^\d+$/.test(value) ? `${value}kg` : null;
}

export function ageCategory(code: string): string | null {
  const upper = code.trim().replace(/\s+/g, ' ').toUpperCase();
  const fixed: Record<string, string> = {
    UNI: 'university',
    UNIVERSITY: 'university',
    OPEN: 'senior',
    JUNIOR: 'junior',
    JR: 'junior',
    U11: 'u11',
    '11 & UNDER': 'u11',
    U13: 'u13',
    '12-13YO': 'u13',
    U15: 'u15',
    '14-15YO': 'u15',
    U17: 'u17',
    '16-17YO': 'u17',
  };
  if (fixed[upper]) return fixed[upper];
  if (/^[MW]\d+$/.test(upper)) return `Masters ${upper.slice(1)}`;
  return null;
}

function genderOf(code: string): string | null {
  const upper = code.trim().toUpperCase();
  return upper === 'M' ? 'men' : upper === 'F' ? 'women' : null;
}

const DATE = /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4})$/;

function rowHolder(value: number, words: string[]): RecordHolder | undefined {
  const at = words.findIndex((word) => DATE.test(word));
  if (at < 0) return recordHolder(value, words.join(' '));
  const rest = words.slice(at + 1).join(' ');
  const split = /^(.+?)\s+((?:19|20)\d{2}\s.*)$/.exec(rest);
  return split
    ? recordHolder(value, words.slice(0, at).join(' '), words[at], split[2], split[1])
    : recordHolder(value, words.slice(0, at).join(' '), words[at], rest);
}

const RECORD_ROW = /^(.+?) ([MF]) (\S+) (\S*(?:SNATCH|CLEAN|JERK|TOTAL)\S*) (\S+)(?: (.*))?$/i;
const ADAPTIVE = /^ADAP\b/i;

export type ParsedRecords = {
  records: UsawRecord[];
  unknownAgeGroups: string[];
};

export function parseRecordsReport(pages: string[][]): ParsedRecords {
  const byKey = new Map<string, UsawRecord>();
  const unknown = new Set<string>();
  for (const lines of pages) {
    for (const line of lines) {
      const text = line.replace(/\s+/g, ' ').trim();
      const row = ADAPTIVE.test(text) ? null : RECORD_ROW.exec(text);
      if (!row) continue;
      const [, code = '', genderCode = '', bodyweight = '', lift = '', value = '', rest] = row;
      const gender = genderOf(genderCode);
      if (!gender) continue;
      const age = ageCategory(code);
      if (!age) {
        unknown.add(code);
        continue;
      }
      const weightClass = formatWeightClass(bodyweight);
      if (!weightClass) continue;
      if (!value || value.toUpperCase() === 'STANDARD') continue;
      const weight = pyInt(value);
      if (weight === null) continue;
      const key = `${age}|${gender}|${weightClass}`;
      const record = byKey.get(key) ?? {
        recordType: 'USAW' as const,
        ageCategory: age,
        gender,
        weightClass: weightClass,
        snatchRecord: 0,
        cjRecord: 0,
        totalRecord: 0,
      };
      const liftUpper = lift.toUpperCase();
      const holder = weight === 0 ? undefined : rowHolder(weight, rest ? rest.split(' ') : []);
      if (liftUpper.includes('SNATCH')) {
        record.snatchRecord = weight;
        setHolder(record, 'snatchBy', holder);
      } else if (liftUpper.includes('CLEAN') && liftUpper.includes('JERK')) {
        record.cjRecord = weight;
        setHolder(record, 'cjBy', holder);
      } else if (liftUpper.includes('TOTAL')) {
        record.totalRecord = weight;
        setHolder(record, 'totalBy', holder);
      }
      byKey.set(key, record);
    }
  }
  return { records: [...byKey.values()], unknownAgeGroups: [...unknown].sort() };
}

export function parseRecords(pages: string[][]): UsawRecord[] {
  return parseRecordsReport(pages).records;
}
