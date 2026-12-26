export const ATHLETE_LABEL_SEPARATOR = ' · ';

export function athleteLabel(name: string, wso: string | undefined, category: string | null, club?: string): string {
  return [name, wso?.trim() || 'Unknown WSO', category ?? 'Unknown Age Category', club?.trim()].filter(Boolean).join(ATHLETE_LABEL_SEPARATOR);
}

export function numberedLabels(labels: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const next = new Map<string, number>();
  return labels.map((label) => {
    if (counts.get(label) === 1) return label;
    const number = (next.get(label) ?? 0) + 1;
    next.set(label, number);
    return `${label} #${number}`;
  });
}

export function wrappedLabelYear(query: string, year: number, pickedYear?: number): number {
  return pickedYear !== undefined && query.indexOf(ATHLETE_LABEL_SEPARATOR) > 0 ? pickedYear : year;
}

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

export function distinctNameKeys(names: readonly string[]): string[] {
  return Array.from(new Set(names.map(normalizeName)));
}
