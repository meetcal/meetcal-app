import { itemAt } from './json';
import { normalizeName } from './names';
import { squash } from './normalize';

export function directoryText(names: readonly string[]): string {
  return names.join('\n');
}

export function directoryNames(text: string): string[] {
  return text.split('\n').filter((line) => line.length > 0);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const APOSTROPHES = "'\u2019\u2018\u02bc\u00b4`\u2032";
const APOSTROPHE = new RegExp(`[${APOSTROPHES}]`, 'g');

function searchPattern(query: string): string | null {
  const words = query.normalize('NFC').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return words.map((word) => escapeRegExp(word).replace(APOSTROPHE, `[${APOSTROPHES}]`)).join('[^\\S\\n]+');
}

export function nameMatcher(query: string): (name: string) => boolean {
  const source = searchPattern(query);
  if (source === null) return () => false;
  const pattern = new RegExp(source, 'iu');
  return (name) => pattern.test(name.normalize('NFC'));
}

export function searchDirectory(directory: string, query: string, limit: number): string[] {
  const names: string[] = [];
  const source = searchPattern(query);
  if (source === null) return names;
  const seen = new Set<string>();
  const text = directory.normalize('NFC');
  const pattern = new RegExp(source, 'giu');
  while (names.length < limit) {
    const match = pattern.exec(text);
    if (!match) break;
    const lineStart = text.lastIndexOf('\n', match.index) + 1;
    const newline = text.indexOf('\n', match.index);
    const lineEnd = newline === -1 ? text.length : newline;
    const name = text.slice(lineStart, lineEnd);
    const key = normalizeName(name);
    if (!seen.has(key)) {
      seen.add(key);
      names.push(name);
    }
    pattern.lastIndex = lineEnd + 1;
  }
  return names;
}

export function foldForShards(text: string): string {
  let folded = '';
  for (const ch of squash(text).replace(APOSTROPHE, "'")) {
    if (ch === 'K') folded += 'k';
    else if (ch === '\u017f') folded += 's';
    else if (ch.charCodeAt(0) < 128) folded += ch.toLowerCase();
    else folded += ch;
  }
  return folded;
}

export function nameBigrams(name: string): Set<string> {
  const chars = [...foldForShards(name)];
  const bigrams = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) bigrams.add(itemAt(chars, i) + itemAt(chars, i + 1));
  return bigrams;
}

export function queryBigrams(query: string): string[] | null {
  const folded = foldForShards(query);
  if (folded.length < 2 || !/^[\x20-\x7e]+$/.test(folded)) return null;
  return [...nameBigrams(query)];
}

export function shardDirectory(names: readonly string[]): Map<string, string[]> {
  const shards = new Map<string, string[]>();
  for (const name of names) {
    for (const bigram of nameBigrams(name)) {
      const shard = shards.get(bigram);
      if (shard) shard.push(name);
      else shards.set(bigram, [name]);
    }
  }
  return shards;
}
