export function foldForNameSearch(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

export function searchWords(query: string): string[] {
  const trimmed = foldForNameSearch(query).trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

export function nameMatchesSearchWords(name: string, words: readonly string[]): boolean {
  return lowerNameMatchesSearchWords(foldForNameSearch(name), words);
}

export function lowerNameMatchesSearchWords(
  lowerName: string,
  words: readonly string[],
): boolean {
  return words.every((word) => lowerName.includes(word));
}
