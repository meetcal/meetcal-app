import AsyncStorage from '@react-native-async-storage/async-storage';
import * as StoreReview from 'expo-store-review';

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

export async function loadReviewPromptState(): Promise<ReviewPromptState> {
  const [countRaw, promptedRaw] = await Promise.all([
    AsyncStorage.getItem(REVIEW_COUNT_KEY),
    AsyncStorage.getItem(REVIEW_PROMPTED_KEY),
  ]);
  return parseReviewPromptState(countRaw, promptedRaw);
}

export async function requestStoreReview(): Promise<boolean> {
  try {
    if (!(await StoreReview.isAvailableAsync())) return false;
    await StoreReview.requestReview();
    return true;
  } catch (error) {
    console.warn('Store review request failed', error);
    return false;
  }
}

export function shouldRequestFirstSaveReview(
  savedBeforeRaw: string | null,
  shownRaw: string | null,
): boolean {
  return !savedBeforeRaw && !shownRaw;
}

export async function requestReviewAfterFirstSave(): Promise<void> {
  try {
    const [savedBefore, shown] = await Promise.all([
      AsyncStorage.getItem(FIRST_SAVE_KEY),
      AsyncStorage.getItem(FIRST_SAVE_REVIEW_SHOWN_KEY),
    ]);
    if (!shouldRequestFirstSaveReview(savedBefore, shown)) return;
    await AsyncStorage.setItem(FIRST_SAVE_KEY, 'true');
    if (await requestStoreReview()) {
      await AsyncStorage.setItem(FIRST_SAVE_REVIEW_SHOWN_KEY, 'true');
    }
  } catch (error) {
    console.error('Error checking review status:', error);
  }
}
