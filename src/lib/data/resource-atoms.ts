import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import type { Scope } from "effect/Scope";

import type {
  MutableResource,
  ResourceCacheEntry,
  ResourceRevalidation,
  ResourceSource,
} from "@/lib/data/mutable-resource";
import { viewAtom } from "@/lib/data/view-atom";
import { thrownError } from "@/lib/effects";

export type ResourceView<T> = {
  data: T;
  tag: string | null | undefined;
  isStored: boolean;
  error: string | null;
  refreshError: string | null;
  isInitialLoading: boolean;
  nothingStored: boolean;
  isRefreshing: boolean;
  lastUpdatedAt: number | null;
  source: ResourceSource | null;
};

export type ResourceAtoms<T> = {
  view: Atom.Writable<ResourceView<T>>;
  whileOpen: Effect.Effect<never, never, AtomRegistry | Scope>;
  refreshed: (options?: { inBackground: boolean }) => Effect.Effect<boolean, never, AtomRegistry>;
};

const blankView = <T>(initialData: T, isInitialLoading: boolean): ResourceView<T> => ({
  data: initialData,
  tag: undefined,
  isStored: true,
  error: null,
  refreshError: null,
  isInitialLoading,
  nothingStored: false,
  isRefreshing: false,
  lastUpdatedAt: null,
  source: null,
});

const showingCached = <T>(view: ResourceView<T>, cached: ResourceCacheEntry<T>): ResourceView<T> => ({
  ...view,
  data: cached.data,
  tag: cached.tag,
  isStored: true,
  isInitialLoading: false,
  lastUpdatedAt: cached.lastUpdatedAt,
  source: "cache",
});

const showingAnswer = <T>(view: ResourceView<T>, answer: ResourceRevalidation<T>): ResourceView<T> => {
  if (answer.refusedFresh && view.source) return { ...view, error: null, refreshError: null };
  return {
    ...view,
    data: answer.data,
    tag: answer.tag,
    isStored: answer.stored !== false,
    error: null,
    refreshError: null,
    lastUpdatedAt: answer.lastUpdatedAt,
    source: answer.refusedFresh ? "cache" : answer.source,
  };
};

const settled = <T>(view: ResourceView<T>): ResourceView<T> => ({ ...view, isInitialLoading: false, isRefreshing: false });

const failureMessage = (error: unknown) => (error instanceof Error ? error.message : "An error occurred");

export function idleResourceAtoms<T>(initialData: T): ResourceAtoms<T> {
  return {
    view: viewAtom(blankView(initialData, false)),
    whileOpen: Effect.never,
    refreshed: () => Effect.succeed(true),
  };
}

export function resourceAtoms<T, TParams extends readonly unknown[]>(
  resource: MutableResource<T, TParams>,
  params: TParams,
  initialData: T,
): ResourceAtoms<T> {
  const key = resource.getKey(...params);
  const view = viewAtom(blankView(initialData, true));
  let isOpen = false;
  const change = (next: (current: ResourceView<T>) => ResourceView<T>) => Atom.update(view, next);

  const failedLoad = (failure: unknown) =>
    Effect.sync(() => {
      const error = thrownError(failure);
      console.warn("Failed to load resource", { key, error });
      return failureMessage(error);
    });

  const asked = Effect.fnUntraced(function* (
    ask: (shown: ResourceView<T>) => Effect.Effect<ResourceRevalidation<T>, Error>,
    inBackground: boolean,
  ) {
    const shown = yield* Atom.get(view);
    const hasDataOnScreen = shown.source !== null;
    yield* change((current) =>
      hasDataOnScreen || inBackground ? { ...current, isRefreshing: true } : { ...current, isInitialLoading: true },
    );
    const answer = yield* Effect.result(ask(shown));
    if (!isOpen) return true;
    if (answer._tag === "Success") {
      yield* change((current) => settled(showingAnswer(current, answer.success)));
      return true;
    }
    const message = yield* failedLoad(answer.failure);
    yield* change((current) => settled(hasDataOnScreen ? { ...current, refreshError: message } : { ...current, error: message }));
    return false;
  });

  const publishedAnswers = Effect.gen(function* () {
    const registry = yield* AtomRegistry;
    let anyPublished = false;
    const subscribed = Effect.sync(() =>
      resource.subscribe(key, (answer) => {
        anyPublished = true;
        registry.update(view, (current) =>
          showingAnswer(current, resource.isEqual(current.data, answer.data) ? { ...answer, data: current.data } : answer),
        );
      }),
    );
    yield* Effect.acquireRelease(subscribed, (unsubscribe) => Effect.sync(unsubscribe));
    return { any: () => anyPublished };
  });

  const loadedThenAsked = Effect.gen(function* () {
    const published = yield* publishedAnswers;
    const cached = yield* resource.loadCached(...params);
    yield* change((current) => ({ ...current, nothingStored: cached === null }));
    if (published.any()) return yield* change((current) => ({ ...current, isInitialLoading: false }));
    if (cached) yield* change((current) => showingCached(current, cached));
    yield* asked(() => resource.revalidateWithCached(cached, ...params), false);
  });

  const opened = Effect.acquireRelease(
    Effect.sync(() => {
      isOpen = true;
    }),
    () =>
      Effect.sync(() => {
        isOpen = false;
      }),
  );

  const whileOpen = opened.pipe(
    Effect.andThen(loadedThenAsked),
    Effect.catch((failure) =>
      failedLoad(failure).pipe(Effect.flatMap((error) => change((current) => settled({ ...current, error })))),
    ),
    Effect.andThen(Effect.never),
  );

  return {
    view,
    whileOpen,
    refreshed: ({ inBackground } = { inBackground: false }) =>
      asked((shown) => {
        if (shown.source === null || !shown.isStored) return resource.revalidate(...params);
        return resource.revalidateShown({ data: shown.data, lastUpdatedAt: shown.lastUpdatedAt, tag: shown.tag }, ...params);
      }, inBackground),
  };
}
