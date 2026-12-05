export function normalizeName(name: string): string {
  return name.normalize('NFC').split(/\s+/).filter(Boolean).join(' ').toLowerCase();
}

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

export function cleanNameList(names: readonly string[]): string[] {
  return names.map((name) => name.trim()).filter((name) => name.length > 0);
}

export function requestedNamesByKey(names: readonly string[]): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const name of names) {
    const key = normalizeName(name);
    const spellings = byKey.get(key);
    if (spellings) {
      spellings.push(name);
    } else {
      byKey.set(key, [name]);
    }
  }
  return byKey;
}

export function distinctNameKeys(names: readonly string[]): string[] {
  return Array.from(new Set(names.map(normalizeName)));
}
