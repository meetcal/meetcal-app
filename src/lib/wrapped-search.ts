import * as Effect from 'effect/Effect';
import * as Atom from 'effect/reactivity/Atom';
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry';

import { wrappedLabelYear } from '../../convex/lib/names';
import { wrappedAnswer, type ApiWrappedAnswer } from '@/lib/api/wrapped-api';
import { viewAtom } from '@/lib/data/view-atom';
import { logged } from '@/lib/device-storage';
import { bugsAsFailures } from '@/lib/effects';
import { showToast, type ToastOptions } from '@/lib/toast';
import { toWrappedStats } from '@/lib/wrapped-stats';
import type { WrappedStats } from '@/types/wrapped';

export type WrappedYear = {
  athleteName: string;
  stats: WrappedStats;
  yearSearched: number;
};

type WrappedSearchView = {
  loading: boolean;
  possibleNames: { names: string[]; year: number } | null;
  wrapped: WrappedYear | null;
};

type WrappedQuery = { typed: string; year: number; pickedYear: number | undefined };

export const MAX_NAME_SUGGESTIONS = 8;

const told = (type: ToastOptions['type'], message: string) => Effect.sync(() => showToast({ type, message }));

export function wrappedSearch() {
  const view = viewAtom<WrappedSearchView>({ loading: false, possibleNames: null, wrapped: null });
  const change = (next: Partial<WrappedSearchView>) => Atom.update(view, (current) => ({ ...current, ...next }));

  const answerShown = (answer: ApiWrappedAnswer, { typed, year, pickedYear }: WrappedQuery): Effect.Effect<void, never, AtomRegistry> => {
    const name = typed.trim();
    switch (answer.kind) {
      case 'none':
        return told('info', `No results found for ${typed} in ${year}`);
      case 'narrow':
        return told('info', `Too many athletes match ${name}. Type more of the name.`);
      case 'tooManyResults':
        return told('error', `${answer.name} has more ${year} results than a Wrapped can hold.`);
      case 'ambiguous':
        return change({ possibleNames: { names: answer.names, year: wrappedLabelYear(name, year, pickedYear) } }).pipe(
          Effect.andThen(
            told(
              'info',
              answer.truncated
                ? `Many athletes match ${name}. Pick one, or type more of the name.`
                : `Several athletes match ${name}. Pick one.`,
            ),
          ),
        );
      case 'athlete':
        return change({ wrapped: { athleteName: answer.name, stats: toWrappedStats(answer.stats), yearSearched: year } });
    }
  };

  const searchFailed = (failure: unknown) =>
    logged('Error searching for a Wrapped:')(failure).pipe(Effect.andThen(told('error', 'An unexpected error occurred')));

  return {
    view,
    searched: Effect.fnUntraced(function* (query: WrappedQuery) {
      const name = query.typed.trim();
      yield* change({ loading: true, possibleNames: null });
      yield* wrappedAnswer(name, query.year, query.pickedYear).pipe(
        Effect.flatMap((answer) => answerShown(answer, query)),
        bugsAsFailures,
        Effect.catch(searchFailed),
      );
      yield* change({ loading: false });
    }),
  };
}
