import { useState, useCallback } from "react";

interface UseFilterStateOptions<T extends Record<string, string>> {
  defaultFilters: T;
  onReset?: () => T;
  resetKey?: string;
}

export function useFilterState<T extends Record<string, string>>(
  options: UseFilterStateOptions<T>,
) {
  const { defaultFilters, onReset, resetKey } = options;
  const [filters, setFilters] = useState<T>(defaultFilters);
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [appliedResetKey, setAppliedResetKey] = useState(resetKey);
  if (resetKey !== appliedResetKey) {
    setAppliedResetKey(resetKey);
    setFilters(defaultFilters);
    setShowFilterModal(false);
  }

  const openFilters = useCallback(() => setShowFilterModal(true), []);

  const closeFilterModal = useCallback(() => setShowFilterModal(false), []);

  const applyFilters = useCallback((newFilters: Record<string, string>) => {
    setFilters((previous) => ({ ...previous, ...newFilters }));
    setShowFilterModal(false);
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(onReset ? onReset() : defaultFilters);
  }, [onReset, defaultFilters]);

  return {
    filters,
    setFilters,
    openFilters,
    filterModalProps: {
      visible: showFilterModal,
      onClose: closeFilterModal,
      filters,
      onApplyFilters: applyFilters,
      onResetFilters: resetFilters,
    },
  };
}
