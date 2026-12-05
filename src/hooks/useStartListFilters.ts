import { useCallback, useState } from "react";

import {
  applyStartListPillSelection,
  DEFAULT_START_LIST_FILTERS,
  type StartListFilters,
} from "@/lib/start-list-utils";

type FiltersState = { meet: string | null; filters: StartListFilters };

export function useStartListFilters(meet: string | null) {
  const [state, setState] = useState<FiltersState>(() => ({
    meet,
    filters: DEFAULT_START_LIST_FILTERS,
  }));
  if (state.meet !== meet) {
    setState({ meet, filters: DEFAULT_START_LIST_FILTERS });
  }
  const filters =
    state.meet === meet ? state.filters : DEFAULT_START_LIST_FILTERS;

  const update = useCallback(
    (next: (current: StartListFilters) => StartListFilters) => {
      setState((previous) => ({
        meet: previous.meet,
        filters: next(previous.filters),
      }));
    },
    [],
  );

  const selectPill = useCallback(
    (id: string, value: string) =>
      update((current) => applyStartListPillSelection(current, id, value)),
    [update],
  );
  const setClub = useCallback(
    (club: string) => update((current) => ({ ...current, club })),
    [update],
  );
  const setSearch = useCallback(
    (search: string) => update((current) => ({ ...current, search })),
    [update],
  );
  const resetFilters = useCallback(
    () => update(() => DEFAULT_START_LIST_FILTERS),
    [update],
  );

  return { filters, selectPill, setClub, setSearch, resetFilters };
}
