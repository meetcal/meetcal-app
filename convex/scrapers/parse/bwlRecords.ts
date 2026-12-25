import { LIFT_NAMES, liftNamed, recordClass, type LiftName, type RecordClass, type RecordGroup, type RecordHolder } from '../lib/recordClass';
import { errorMessage } from '../../lib/errors';
import { isRecord, itemAt, kindOf } from '../../lib/json';
import type { SourceFailure } from '../../lib/cronAlerts';
import { parseHtml, type HTMLElement } from '../lib/html';
import { recordHolder } from './holder';

export const BWL_RECORDS_PAGE_API = 'https://britishweightlifting.org/wp-json/wp/v2/pages?slug=results-rankings-and-records';

export const BWL_RECORD_AGES = ['Senior', 'U23', 'U20', 'U17', 'U15'] as const;
const GENDERS = ['Men', 'Women'] as const;
const WEIGHTLIFTING_ROW = 'Weightlifting';

export function recordsPageHtml(payload: unknown): string {
  const page = Array.isArray(payload) ? (payload[0] as unknown) : undefined;
  const content = isRecord(page) ? page.content : undefined;
  const rendered = isRecord(content) ? content.rendered : undefined;
  if (typeof rendered !== 'string' || !rendered.trim()) {
    throw new Error(`bwl-records: the WordPress page API answered ${kindOf(payload)} without the page's content.rendered`);
  }
  return rendered;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

export function sectionGroup(title: string): RecordGroup | null {
  const match = /^(Senior|Under (\d+)) (Men|Women)$/i.exec(squash(title));
  if (!match) return null;
  const ageCategory = match[2] ? `U${match[2]}` : 'Senior';
  if (!(BWL_RECORD_AGES as readonly string[]).includes(ageCategory)) return null;
  return { ageCategory, gender: (match[3] ?? '').toLowerCase() === 'men' ? 'Men' : 'Women' };
}

export function bwlWeightClass(title: string): string {
  const match = /^(\d+)(\+)?\s*kg\s+Category$/i.exec(squash(title));
  if (!match) throw new Error(`unreadable class heading ${JSON.stringify(title)}`);
  return `${match[1]}${match[2] ?? ''}kg`;
}

const LIFT_LABEL = /^(Snatch|Clean & Jerk|Total)(?:\s*[–—-]\s*(\d+)\s*kg)?\s*:?$/i;
const VALUE = /^(\d+)\s*kg$/i;
const PART_SEPARATOR = /\s+[–—-]\s+/;
const BRITISH_STANDARD = /^British Standard$/i;

type LabelledLift = { lift: LiftName; value: number; by: RecordHolder | undefined };

export function readLift(medal: HTMLElement): LabelledLift {
  const strong = medal.querySelector('strong');
  const label = squash(strong?.text ?? '');
  const labelled = LIFT_LABEL.exec(label);
  const lift = liftNamed(labelled?.[1] ?? '');
  if (!labelled || !lift) throw new Error(`unreadable lift label ${JSON.stringify(label)}`);
  const rest = squash(medal.childNodes.filter((node) => node !== strong).map((node) => node.text).join(' '));
  const parts = rest.split(PART_SEPARATOR).filter((part) => part !== '');
  const inLabel = labelled[2];
  const valueText = inLabel ?? VALUE.exec(parts[0] ?? '')?.[1];
  const holderParts = inLabel === undefined ? parts.slice(1) : parts;
  if (valueText === undefined) throw new Error(`no weight in ${JSON.stringify(`${label} ${rest}`)}`);
  const [name, ...meet] = holderParts;
  if (name === undefined) throw new Error(`no holder in ${JSON.stringify(`${label} ${rest}`)}`);
  const value = Number(valueText);
  if (BRITISH_STANDARD.test(name) && meet.length === 0) return { lift, value, by: recordHolder(value, 'Standard') };
  return { lift, value, by: recordHolder(value, name, undefined, meet.join(' – ')) };
}

function readClass(category: HTMLElement, group: RecordGroup): RecordClass {
  const weightClass = bwlWeightClass(category.querySelector('.bwl-results__cat-title')?.text ?? '');
  const read = new Map<LiftName, LabelledLift>();
  for (const medal of category.querySelectorAll('.bwl-results__medal-text')) {
    const labelled = readLift(medal);
    if (read.has(labelled.lift)) throw new Error(`${weightClass} lists its ${labelled.lift} twice`);
    read.set(labelled.lift, labelled);
  }
  const [snatch, cj, total] = LIFT_NAMES.map((lift) => read.get(lift));
  if (!snatch || !cj || !total) throw new Error(`${weightClass} has no ${LIFT_NAMES.filter((lift) => !read.has(lift)).join(', ')}`);
  return recordClass({ ...group, weightClass }, { snatch, cj, total });
}

function readSection(item: HTMLElement, group: RecordGroup): RecordClass[] {
  const records = item.querySelectorAll('.bwl-results__cat').map((category) => readClass(category, group));
  if (records.length === 0) throw new Error('lists no weight classes');
  const classes = records.map((record) => record.weightClass);
  const repeated = classes.find((weightClass, index) => classes.indexOf(weightClass) !== index);
  if (repeated) throw new Error(`lists ${repeated} twice`);
  return records;
}

export type ParsedBwlRecords = { records: RecordClass[]; failures: SourceFailure[] };

export function parseBwlRecords(html: string): ParsedBwlRecords {
  const rows = parseHtml(html)
    .querySelectorAll('.bwl-results__main')
    .filter((row) => squash(row.querySelector('.bwl-results__rowtitle')?.text ?? '') === WEIGHTLIFTING_ROW);
  if (rows.length !== 1) throw new Error(`bwl-records: expected one ${WEIGHTLIFTING_ROW} records section on the page, found ${rows.length}`);
  const records: RecordClass[] = [];
  const failures: SourceFailure[] = [];
  const read = new Set<string>();
  for (const item of itemAt(rows, 0).querySelectorAll('.bwl-results__item')) {
    const title = squash(item.querySelector('.bwl-results__item-title')?.text ?? '');
    const group = sectionGroup(title);
    if (!group) {
      failures.push({ source: `section ${title}`, error: `${JSON.stringify(title)} is not a section the parser knows (parse/bwlRecords.ts sectionGroup); its rows were not stored` });
      continue;
    }
    const source = `${group.ageCategory} ${group.gender}`;
    if (read.has(source)) {
      failures.push({ source, error: 'the page lists this section twice' });
      continue;
    }
    read.add(source);
    try {
      records.push(...readSection(item, group));
    } catch (error) {
      failures.push({ source, error: errorMessage(error) });
    }
  }
  for (const ageCategory of BWL_RECORD_AGES) {
    for (const gender of GENDERS) {
      if (!read.has(`${ageCategory} ${gender}`)) failures.push({ source: `${ageCategory} ${gender}`, error: 'not on the page' });
    }
  }
  return { records, failures };
}
