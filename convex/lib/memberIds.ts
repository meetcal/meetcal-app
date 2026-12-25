import { normalizeName } from './names';

export const PLACEHOLDER_MEMBER_ID_PREFIX = 'noid:';

export function placeholderMemberId(name: string): string {
  const normalized = name.split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  return `${PLACEHOLDER_MEMBER_ID_PREFIX}${normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`;
}

export const isPlaceholderMemberId = (id: string) => id.startsWith(PLACEHOLDER_MEMBER_ID_PREFIX);

export const hasNoMemberId = (id: string) => id === '' || isPlaceholderMemberId(id);

export const ONE_OFF_MEMBER_ID = /^[1-9]\d{8}$/;

const SHORTEST_CURRENT_MEMBERSHIP = 6;

const wordsOf = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((word) => word.length > 1);

export function memberIdNamesLifter(entry: { memberId: string; name: string }, lifterNameKeys: Iterable<string>): boolean {
  const nameKeys = [...lifterNameKeys];
  if (nameKeys.includes(normalizeName(entry.name))) return true;
  if (entry.memberId.length < SHORTEST_CURRENT_MEMBERSHIP) return false;
  const entered = new Set(wordsOf(entry.name));
  return nameKeys.some((nameKey) => wordsOf(nameKey).some((word) => entered.has(word)));
}
