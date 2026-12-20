import { isPlausibleResult, totalAddsUp } from '../../lib/plausible';
import { contradictsWchBest } from '../../lib/wch';

export type LiftField = 'snatch1' | 'snatch2' | 'snatch3' | 'snatchBest' | 'cj1' | 'cj2' | 'cj3' | 'cjBest' | 'total';

export type Performance = Record<Exclude<LiftField, 'snatchBest' | 'cjBest' | 'total'>, number | null> & { snatchBest: number; cjBest: number; total: number };

export function weight(text: string): number | null {
  const clean = text
    .trim()
    .replace(/\*+$/, '')
    .replace(/\s*kg$/i, '')
    .replace(',', '.');
  return /^-?\d{1,3}(?:\.\d+)?$/.test(clean) ? Number(clean) : null;
}

const MISSED = /^(?:\((-?\d+(?:[.,]\d+)?)\)|[x×−–] *(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?) *[x×])$/i;
const NONE = /^(?:-|–|—|DNF|NM|D[NQ]S?|N\/A|X)$/i;
const KG_PER_LB = 0.45359237;

function attempt(text: string | undefined): number | null {
  if (!text) return null;
  const missed = MISSED.exec(text.replace(/\(x\)$/i, 'x'));
  if (!missed) return weight(text);
  const value = weight(missed[1] ?? missed[2] ?? missed[3] ?? '');
  return value === null ? null : -Math.abs(value);
}

function reported(text: string | undefined): number | null {
  if (text === undefined) return null;
  if (NONE.test(text)) return 0;
  const value = weight(text);
  return value !== null && value >= 0 ? value : null;
}

type Lift = { attempts: (number | null)[]; best: number | null };

function liftOf(cells: ReadonlyMap<LiftField, string>, lift: 'snatch' | 'cj'): Lift {
  const attempts = [attempt(cells.get(`${lift}1`)), attempt(cells.get(`${lift}2`)), attempt(cells.get(`${lift}3`))];
  return { attempts, best: reported(cells.get(`${lift}Best`)) };
}

function candidates(lift: Lift, unsigned: boolean): number[] {
  if (lift.best !== null) return [lift.best];
  const made = lift.attempts.filter((n): n is number => n !== null && n > 0);
  return unsigned ? [...new Set(made)] : [Math.max(0, ...made)];
}

function bestPair(snatch: Lift, cj: Lift, total: number, unsigned: boolean): [number, number] | null {
  const snatches = candidates(snatch, unsigned);
  const jerks = candidates(cj, unsigned);
  if (total === 0) {
    const a = Math.max(0, ...snatches);
    const b = Math.max(0, ...jerks);
    if (a === 0 && b === 0 && ![...snatch.attempts, ...cj.attempts].some((n) => n !== null && n < 0)) return null;
    return a === 0 || b === 0 ? [a, b] : null;
  }
  const pairs: [number, number][] = [];
  for (const a of snatches) {
    for (const b of jerks) if (a > 0 && b > 0 && totalAddsUp(total, a, b, 'isBothLiftsOrNone')) pairs.push([a, b]);
  }
  return pairs.length === 1 ? (pairs[0] ?? null) : null;
}

export function performance(cells: ReadonlyMap<LiftField, string>, unsigned = false, pounds = false): Performance | null {
  const total = reported(cells.get('total'));
  if (total === null) return null;
  const snatch = liftOf(cells, 'snatch');
  const cj = liftOf(cells, 'cj');
  if (total === 0 && [snatch, cj].some((lift) => lift.best === null && (unsigned || lift.attempts.every((value) => value === null)))) return null;
  const pair = bestPair(snatch, cj, total, unsigned);
  if (!pair) return null;
  const [snatchBest, cjBest] = pair;
  const kg = (n: number) => (pounds ? Math.round(n * KG_PER_LB * 10) / 10 : n);
  const attempts = (lift: Lift, best: number) => {
    if (!unsigned && contradictsWchBest(best, lift.attempts)) return [];
    const ambiguous = unsigned || lift.attempts.some((n) => n !== null && n > best);
    return lift.attempts.map((n) => (n === null || n === 0 || (ambiguous && n > 0) ? null : kg(n)));
  };
  const [snatch1 = null, snatch2 = null, snatch3 = null] = attempts(snatch, snatchBest);
  const [cj1 = null, cj2 = null, cj3 = null] = attempts(cj, cjBest);
  const row = { snatch1, snatch2, snatch3, snatchBest: kg(snatchBest), cj1, cj2, cj3, cjBest: kg(cjBest), total: kg(total) };
  return isPlausibleResult(row) ? row : null;
}
