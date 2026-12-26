export type MeetsListState = 'loading' | 'failed' | 'ready';

export const MEETS_LOADING_LABEL = 'Loading meets...';
export const MEETS_LOAD_FAILED_MESSAGE = "Couldn't load meets. Check your connection and try again.";

type MeetsListView = {
  data: readonly unknown[];
  isInitialLoading: boolean;
  error: string | null;
  refreshError: string | null;
};

export function meetsListState({ data, isInitialLoading, error, refreshError }: MeetsListView): MeetsListState {
  if (data.length > 0) return 'ready';
  if ((error ?? refreshError) !== null) return 'failed';
  return isInitialLoading ? 'loading' : 'ready';
}

export function noMeetsMessage(state: MeetsListState, noMeets: string): string {
  if (state === 'loading') return MEETS_LOADING_LABEL;
  return state === 'failed' ? MEETS_LOAD_FAILED_MESSAGE : noMeets;
}
