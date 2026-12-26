import { isListOf, isNumber, isPairOf, isString, parsedAs } from './json';
import type { QueryCtx } from '../_generated/server';
import { nameMatcher, queryBigrams, searchDirectory } from './directory';
import { everyFederation, isShownByDefault, type FederationFilter } from './federations';
import { readHistories, readSummaries } from './history';
import { distinctNameKeys, normalizeName } from './names';
import { newestSpelling } from './nameSpelling';
import type { ApiLiftingResult } from './results';
import { compareBytes } from './sort';
import { apiError } from './validation';
import { RESULT_NAMES_VIEW, SEARCH_SHARD_SIZES_VIEW, searchShardKey } from './viewKeys';
import { readViewJsonAnyAge, readViewTextAnyAge } from './views';

export type Histories = Map<string, ApiLiftingResult[]>;

export const MAX_SEARCH_RESULT_ROWS = 600;
const MAX_SEARCH_SUGGESTIONS = 8;
export const MAX_FALLBACK_NAMES = 1000;
export const MAX_SCANNED_NAMES = 2500;

async function directory(ctx: QueryCtx): Promise<string> {
  const text = await readViewTextAnyAge(ctx, RESULT_NAMES_VIEW);
  if (text === null) throw apiError(503, 'search directory is not built yet');
  return text;
}

async function searchText(ctx: QueryCtx, query: string): Promise<string> {
  const bigrams = queryBigrams(query);
  if (bigrams) {
    const sizesText = await readViewJsonAnyAge(ctx, SEARCH_SHARD_SIZES_VIEW);
    if (sizesText !== null) {
      const sizes = new Map(parsedAs(sizesText, isListOf(isPairOf(isString, isNumber)), 'the search shard sizes'));
      let rarest: string | null = null;
      for (const bigram of bigrams) {
        const size = sizes.get(bigram) ?? 0;
        if (size === 0) return '';
        if (rarest === null || size < (sizes.get(rarest) ?? 0)) rarest = bigram;
      }
      if (rarest !== null) {
        const shard = await readViewTextAnyAge(ctx, searchShardKey(rarest));
        if (shard !== null) return shard;
      }
    }
  }
  return await directory(ctx);
}

function inRange(history: readonly ApiLiftingResult[], start: string, end: string): ApiLiftingResult[] {
  return history.filter((row) => row.date >= start && row.date <= end).reverse();
}

export type SearchAnswer = {
  matched_name: string | null;
  suggestions: string[];
  results: ApiLiftingResult[];
  truncated: boolean;
};

function mostRecent(rows: ApiLiftingResult[]): { results: ApiLiftingResult[]; truncated: boolean } {
  if (rows.length <= MAX_SEARCH_RESULT_ROWS) return { results: rows, truncated: false };
  return { results: rows.slice(rows.length - MAX_SEARCH_RESULT_ROWS), truncated: true };
}

export function exactSearchAnswer(
  history: readonly ApiLiftingResult[],
  start: string,
  end: string,
): SearchAnswer | null {
  const rows = inRange(history, start, end);
  const matchedName = newestSpelling(rows);
  if (matchedName === null) return null;
  return { matched_name: matchedName, suggestions: [], ...mostRecent(rows) };
}

export function fallbackSearchAnswer(
  query: string,
  matched: readonly string[],
  histories: Histories,
  start: string,
  end: string,
): SearchAnswer {
  const matches = nameMatcher(query);
  const rows: ApiLiftingResult[] = [];
  for (const history of histories.values()) {
    for (const row of inRange(history, start, end)) {
      if (matches(row.name)) rows.push(row);
    }
  }
  rows.sort((a, b) => compareBytes(a.date, b.date));
  const { results, truncated } = mostRecent(rows);
  return {
    matched_name: null,
    suggestions: matched.slice(0, MAX_SEARCH_SUGGESTIONS),
    results,
    truncated: truncated || matched.length >= MAX_FALLBACK_NAMES,
  };
}

async function hasShownResults(ctx: QueryCtx, names: readonly string[], shown: FederationFilter): Promise<Set<string>> {
  if (shown === isShownByDefault) {
    const summaries = await readSummaries(ctx, names.map(normalizeName), 'latest');
    return new Set(names.filter((name) => (summaries.get(normalizeName(name))?.latest.length ?? 0) > 0));
  }
  const histories = await readShownHistories(ctx, names.map(normalizeName), shown);
  return new Set(names.filter((name) => (histories.get(normalizeName(name))?.length ?? 0) > 0));
}

async function shownNames(ctx: QueryCtx, candidates: readonly string[], limit: number, shown: FederationFilter): Promise<string[]> {
  const kept: string[] = [];
  for (let read = 0; read < candidates.length && kept.length < limit; ) {
    const batch = candidates.slice(read, read + Math.max(limit, read));
    const withResults = await hasShownResults(ctx, batch, shown);
    kept.push(...batch.filter((name) => withResults.has(name)));
    read += batch.length;
  }
  return kept.slice(0, limit);
}

async function shownMatches(ctx: QueryCtx, text: string, query: string, limit: number, shown: FederationFilter): Promise<{ names: string[]; truncated: boolean }> {
  if (shown === everyFederation) {
    const names = searchDirectory(text, query, limit);
    return { names, truncated: names.length >= limit };
  }
  const candidates = searchDirectory(text, query, MAX_SCANNED_NAMES);
  const names = await shownNames(ctx, candidates, limit, shown);
  return { names, truncated: names.length >= limit || candidates.length >= MAX_SCANNED_NAMES };
}

export async function suggestionsFromDirectory(ctx: QueryCtx, text: string, query: string, shown: FederationFilter): Promise<string[]> {
  return (await shownMatches(ctx, text, query, MAX_SEARCH_SUGGESTIONS, shown)).names;
}

export async function suggestedNames(ctx: QueryCtx, query: string, shown: FederationFilter): Promise<string[]> {
  return await suggestionsFromDirectory(ctx, await searchText(ctx, query), query, shown);
}

export async function readShownHistories(ctx: QueryCtx, keys: readonly string[], shown: FederationFilter): Promise<Histories> {
  const histories = await readHistories(ctx, keys);
  return new Map([...histories].map(([key, rows]) => [key, rows.filter((row) => shown(row.federation))]));
}

export async function datedSearch(
  ctx: QueryCtx,
  query: string,
  start: string,
  end: string,
  {
    exactOnly = false,
    fallbackNames = MAX_FALLBACK_NAMES,
    fallbackForKnownName = true,
    shown = isShownByDefault,
  }: { exactOnly?: boolean; fallbackNames?: number; fallbackForKnownName?: boolean; shown?: FederationFilter } = {},
): Promise<{ answer: SearchAnswer; histories: Histories }> {
  const exactKey = normalizeName(query);
  const histories = await readShownHistories(ctx, [exactKey], shown);
  const history = histories.get(exactKey) ?? [];
  const exact = exactSearchAnswer(history, start, end);
  if (exact) return { answer: exact, histories };
  if (exactOnly || (!fallbackForKnownName && history.length > 0)) {
    return { answer: { matched_name: null, suggestions: await suggestedNames(ctx, query, shown), results: [], truncated: false }, histories };
  }
  const { names, truncated } = await shownMatches(ctx, await searchText(ctx, query), query, fallbackNames, shown);
  if (fallbackNames < MAX_FALLBACK_NAMES && truncated) {
    return { answer: { matched_name: null, suggestions: [], results: [], truncated: true }, histories };
  }
  const matches = await readShownHistories(ctx, distinctNameKeys(names), shown);
  const answer = fallbackSearchAnswer(query, names, matches, start, end);
  return { answer: { ...answer, truncated: answer.truncated || truncated }, histories: matches };
}
