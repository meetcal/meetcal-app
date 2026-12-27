import * as Effect from 'effect/Effect';
import * as StoreReview from 'expo-store-review';

import { logged, loggedAs, storedText, storeJson, storeText } from '@/lib/device-storage';
import { attempting, bugsAsFailures } from '@/lib/effects';

export const REVIEW_COUNT_KEY = 'startListFilterApplyCount';
export const REVIEW_PROMPTED_KEY = 'startListReviewPromptedCounts';
export const REVIEW_COUNTS: readonly number[] = [5, 50, 100];

export const FIRST_SAVE_KEY = 'hasSavedBefore';
export const FIRST_SAVE_REVIEW_SHOWN_KEY = 'hasShownReview';

export interface ReviewPromptState {
  applyCount: number;
  promptedCounts: number[];
}

function parseApplyCount(raw: string | null): number {
  if (raw == null) return 0;
  const count = Number(raw);
  return Number.isInteger(count) && count >= 0 ? count : 0;
}

function parsePromptedCounts(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is number => REVIEW_COUNTS.includes(value));
  } catch {
    return [];
  }
}

export function parseReviewPromptState(
  countRaw: string | null,
  promptedRaw: string | null,
): ReviewPromptState {
  return {
    applyCount: parseApplyCount(countRaw),
    promptedCounts: parsePromptedCounts(promptedRaw),
  };
}

export function shouldRequestReview(
  applyCount: number,
  promptedCounts: readonly number[],
): boolean {
  return REVIEW_COUNTS.includes(applyCount) && !promptedCounts.includes(applyCount);
}

export const reviewPromptState = Effect.all([storedText(REVIEW_COUNT_KEY), storedText(REVIEW_PROMPTED_KEY)], {
  concurrency: 'unbounded',
}).pipe(Effect.map(([countRaw, promptedRaw]) => parseReviewPromptState(countRaw, promptedRaw)));

export const applyCountSaved = (count: number) => storeText(REVIEW_COUNT_KEY, String(count));

export const promptedCountsSaved = (counts: readonly number[]) => storeJson(REVIEW_PROMPTED_KEY, counts);

export const storeReviewRequested = Effect.gen(function* () {
  if (!(yield* attempting(() => StoreReview.isAvailableAsync()))) return false;
  yield* attempting(() => StoreReview.requestReview());
  return true;
}).pipe(Effect.catch(loggedAs(false, 'Store review request failed', 'warn')));

export function shouldRequestFirstSaveReview(
  savedBeforeRaw: string | null,
  shownRaw: string | null,
): boolean {
  return !savedBeforeRaw && !shownRaw;
}

export const reviewRequestedAfterFirstSave = Effect.gen(function* () {
  const [savedBefore, shown] = yield* Effect.all([storedText(FIRST_SAVE_KEY), storedText(FIRST_SAVE_REVIEW_SHOWN_KEY)], {
    concurrency: 'unbounded',
  });
  if (!shouldRequestFirstSaveReview(savedBefore, shown)) return;
  yield* storeText(FIRST_SAVE_KEY, 'true');
  if (yield* storeReviewRequested) yield* storeText(FIRST_SAVE_REVIEW_SHOWN_KEY, 'true');
}).pipe(bugsAsFailures, Effect.catch(logged('Error checking review status:')));
