import * as Effect from 'effect/Effect';
import * as Atom from 'effect/reactivity/Atom';
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry';

import { athleteSearch } from '@/lib/api/results-api';
import { viewAtom } from '@/lib/data/view-atom';
import { logged } from '@/lib/device-storage';
import { bugsReported } from '@/lib/effects';
import { isNetworkAvailable } from '@/lib/networkUtils';

export const NAME_SEARCH_MIN_LENGTH = 3;

export const NAME_SEARCH_DEBOUNCE_MS = 350;

export type NameSearchStatus = 'idle' | 'too-short' | 'loading' | 'offline' | 'failed' | 'results';

type NameSearchView = { status: NameSearchStatus; names: string[] };

type NameSearchStep = Effect.Effect<void, never, AtomRegistry>;

type NameSearchOptions = { limit: number | undefined; onAnswer: (query: string, names: string[]) => void };

export type NameSearch = {
  view: Atom.Writable<NameSearchView>;
  asked: (query: string, options: NameSearchOptions) => NameSearchStep;
  cancelled: NameSearchStep;
};

const NO_NAMES: string[] = [];

export function nameSearch(): NameSearch {
  const view = viewAtom<NameSearchView>({ status: 'idle', names: NO_NAMES });
  const nothingFound = (status: NameSearchStatus) => Atom.set(view, { status, names: NO_NAMES });

  const answered = Effect.fnUntraced(function* (query: string, { limit, onAnswer }: NameSearchOptions) {
    if (!(yield* Effect.promise(isNetworkAvailable))) return yield* nothingFound('offline');
    const { suggestions } = yield* athleteSearch(query).pipe(Effect.tapError(logged('Error searching athletes by name:')));
    const names = suggestions.slice(0, limit);
    yield* Atom.set(view, { status: 'results', names });
    onAnswer(query, names);
  });

  return {
    view,
    cancelled: nothingFound('idle'),
    asked: Effect.fnUntraced(function* (query, options) {
      if (query === '') return yield* nothingFound('idle');
      if (query.length < NAME_SEARCH_MIN_LENGTH) return yield* nothingFound('too-short');
      yield* Atom.update(view, ({ names }): NameSearchView => ({ status: 'loading', names }));
      yield* Effect.sleep(NAME_SEARCH_DEBOUNCE_MS);
      yield* answered(query, options).pipe(
        bugsReported('Searching athletes by name hit a bug'),
        Effect.catch(() => nothingFound('failed')),
      );
    }),
  };
}
