export const PLACEHOLDER_MEMBER_ID_PREFIX = 'noid:';

export function placeholderMemberId(name: string): string {
  const normalized = name.split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  return `${PLACEHOLDER_MEMBER_ID_PREFIX}${normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;
}

export const isPlaceholderMemberId = (id: string) => id.startsWith(PLACEHOLDER_MEMBER_ID_PREFIX);

export const hasNoMemberId = (id: string) => id === '' || isPlaceholderMemberId(id);

export const ONE_OFF_MEMBER_ID = /^[1-9]\d{8}$/;

const SHORTEST_CURRENT_MEMBERSHIP = 6;

const NAME_PARTICLES: ReadonlySet<string> = new Set(['al', 'da', 'de', 'del', 'der', 'di', 'dos', 'du', 'el', 'ii', 'iii', 'iv', 'jr', 'la', 'le', 'los', 'san', 'sr', 'st', 'van', 'von']);

export const wordsOf = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);

const isTelling = (word: string) => word.length > 1 && !NAME_PARTICLES.has(word);

export function memberIdNamesLifter(entry: { memberId: string; name: string }, lifterNameKeys: Iterable<string>): boolean {
  const entered = wordsOf(entry.name);
  const known = [...lifterNameKeys].map(wordsOf);
  if (entered.length > 0 && known.some((words) => words.join(' ') === entered.join(' '))) return true;
  if (entry.memberId.length < SHORTEST_CURRENT_MEMBERSHIP) return false;
  return known.some((words) => words.some((word) => isTelling(word) && entered.includes(word)));
}
