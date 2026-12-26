import { normalizeName } from './names';

type DatedName = { name: string; date: string };

export function newestSpellingByAthlete(rows: readonly DatedName[]): Map<string, string> {
  const newest = new Map<string, DatedName>();
  for (const row of rows) {
    const key = normalizeName(row.name);
    const kept = newest.get(key);
    if (key && (kept === undefined || row.date >= kept.date)) newest.set(key, row);
  }
  return new Map([...newest].map(([key, row]) => [key, row.name.trim()]));
}

export function newestSpelling(rows: readonly DatedName[]): string | null {
  const [only] = newestSpellingByAthlete(rows).values();
  return only ?? null;
}
