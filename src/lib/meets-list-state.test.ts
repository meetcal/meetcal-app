import { meetsListState, noMeetsMessage } from '@/lib/meets-list-state';

const EMPTY = { data: [], isInitialLoading: false, error: null, refreshError: null };

describe('meetsListState', () => {
  it.each([
    ['nothing has been answered yet', { isInitialLoading: true }, 'loading'],
    ['the answer had no meets', {}, 'ready'],
    ['the first load failed', { error: 'down' }, 'failed'],
    ['a retry runs after a failed load', { error: 'down', isInitialLoading: true }, 'failed'],
    ['a refresh failed after an answer with no meets', { refreshError: 'down' }, 'failed'],
    ['a refresh failed under a shown list', { data: ['Nationals'], refreshError: 'down' }, 'ready'],
    ['a stored list is shown and the load failed', { data: ['Nationals'], error: 'down' }, 'ready'],
  ])('when %s', (_case, view, state) => {
    expect(meetsListState({ ...EMPTY, ...view })).toBe(state);
  });
});

describe('noMeetsMessage', () => {
  it('keeps the text a screen passes only for an answered list', () => {
    expect(noMeetsMessage('ready', 'None here')).toBe('None here');
    expect(noMeetsMessage('loading', 'None here')).toBe('Loading meets...');
    expect(noMeetsMessage('failed', 'None here')).toBe("Couldn't load meets. Check your connection and try again.");
  });
});
