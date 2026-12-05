import { weightClassKey, type WeightClassSortKey } from './weightClass';

function compareKeys(a: WeightClassSortKey, b: WeightClassSortKey): number {
  if (a[0] !== b[0]) return a[0] ? 1 : -1;
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== b[2]) return a[2] ? 1 : -1;
  return 0;
}

export function sortByWeightClass<T>(items: T[], weightClass: (item: T) => string): T[] {
  const keyed = items.map((item, index) => ({ item, index, key: weightClassKey(weightClass(item)) }));
  keyed.sort((a, b) => compareKeys(a.key, b.key) || a.index - b.index);
  return keyed.map(({ item }) => item);
}

const collator = new Intl.Collator('en-US');

export function compareCollated(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function compareBytes(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
