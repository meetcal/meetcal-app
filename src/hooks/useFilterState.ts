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
  const [tempFilters, setTempFilters] = useState<T>(defaultFilters);
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [appliedResetKey, setAppliedResetKey] = useState(resetKey);
  if (resetKey !== appliedResetKey) {
    setAppliedResetKey(resetKey);
    setFilters(defaultFilters);
    setTempFilters(defaultFilters);
    setShowFilterModal(false);
  }

  const openFilters = useCallback(() => {
    setTempFilters(filters);
    setShowFilterModal(true);
  }, [filters]);

  const closeFilterModal = useCallback(() => {
    setShowFilterModal(false);
  }, []);

  const applyFilters = useCallback((newFilters: Record<string, string>) => {
    setFilters((previous) => ({ ...previous, ...newFilters }));
    setTempFilters((previous) => ({ ...previous, ...newFilters }));
    setShowFilterModal(false);
  }, []);

  const resetFilters = useCallback(() => {
    const resetValues = onReset ? onReset() : defaultFilters;
    setFilters(resetValues);
    setTempFilters(resetValues);
  }, [onReset, defaultFilters]);

  return {
    filters,
    setFilters,
    tempFilters,
    setTempFilters,
    showFilterModal,
    openFilters,
    applyFilters,
    resetFilters,
    filterModalProps: {
      visible: showFilterModal,
      onClose: closeFilterModal,
      filters: tempFilters as Record<string, string>,
      onApplyFilters: applyFilters,
      onResetFilters: resetFilters,
    },
  };
}
