import { itemAt } from '../../../lib/json';
import { parseHtml } from '../../lib/html';
import { recordHolder } from '../holder';
import { liftNamed, recordClass, setLift, type LiftName } from '../recordClass';
import type { WsoRecord } from './common';

export const MISSOURI_VALLEY_URL = 'https://missourivalleyweightlifting.org/records/';

const GENDERS: Record<string, 'Men' | 'Women'> = { women: 'Women', girls: 'Women', men: 'Men', boys: 'Men' };
const MISPRINTED_SNATCH = '5NATCH:';

const liftHeading = (line: string): LiftName | null => {
  const heading = line.toUpperCase();
  if (heading === MISPRINTED_SNATCH) return 'snatch';
  return heading.endsWith(':') ? liftNamed(heading) : null;
};

function isHeading(line: string): boolean {
  return (
    Boolean(GENDERS[line.toLowerCase()] || liftHeading(line) || missouriValleyAge(line)) ||
    /^(\d+\+?)\s*kg$/i.test(line) ||
    /^(?:no records set|find a club|tbd)$/i.test(line)
  );
}

export function missouriValleyAge(line: string): string | null {
  const under = /^(\d+)\s*&\s*under$/i.exec(line);
  if (under) return `U${under[1]}`;
  const range = /^age\s+(\d+)\s*[–-]\s*(\d+)$/i.exec(line);
  if (!range) return null;
  const [low, high] = [Number(range[1]), Number(range[2])];
  if (low >= 35) return `Masters ${low}`;
  if (low >= 21) return 'Senior';
  if (low >= 18) return 'Junior';
  return `U${high}`;
}

export function missouriValleyLines(html: string): string[] {
  const text = parseHtml(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|li|span|strong)>/gi, '$&\n')).text;
  return text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export function parseMissouriValley(lines: readonly string[], wso = 'Missouri Valley'): WsoRecord[] {
  const records = new Map<string, WsoRecord>();
  let gender: 'Men' | 'Women' | null = null;
  let age: string | null = null;
  let weightClass: string | null = null;
  const record = () => {
    if (!gender || !age || !weightClass) throw new Error(`Missouri Valley: a record before its heading (gender ${gender}, age ${age}, class ${weightClass})`);
    const key = JSON.stringify([age, gender, weightClass]);
    let entry = records.get(key);
    if (!entry) {
      entry = recordClass({ wso, ageCategory: age, gender, weightClass });
      records.set(key, entry);
    }
    return entry;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = itemAt(lines, i);
    if (/^find a club$/i.test(line)) break;
    const lower = line.toLowerCase();
    if (GENDERS[lower]) {
      gender = GENDERS[lower];
      age = null;
      weightClass = null;
      continue;
    }
    const ageHeading = missouriValleyAge(line);
    if (ageHeading) {
      age = ageHeading;
      continue;
    }
    const classHeading = /^(\d+\+?)\s*kg$/i.exec(line);
    if (classHeading) {
      weightClass = classHeading[1] ?? '';
      continue;
    }
    if (/^no records set$/i.test(line)) {
      record();
      continue;
    }
    const lift = liftHeading(line);
    if (!lift || !gender) continue;
    const value = lines[i + 1] ?? '';
    i += 1;
    if (/^tbd$/i.test(value)) {
      record();
      continue;
    }
    const kg = /^(\d+(?:\.\d+)?)\s*kg\b\s*(?:[–—-]\s*)?(.*)$/i.exec(value);
    if (!kg) throw new Error(`Missouri Valley: unreadable ${line} value "${value}" (${age} ${gender} ${weightClass})`);
    let name = kg[2];
    if (!name && /[–—-]\s*$/.test(value) && i + 1 < lines.length && !isHeading(lines[i + 1] ?? '')) {
      name = lines[i + 1];
      i += 1;
    }
    const kilos = Math.trunc(Number(kg[1]));
    setLift(record(), lift, kilos, recordHolder(kilos, name));
  }
  return [...records.values()];
}
