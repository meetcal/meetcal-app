export interface PillFilterOption {
  value: string;
  label: string;
}

export interface PillFilterConfig {
  id: string;
  label: string;
  value: string;
  options: PillFilterOption[];
  allOptionLabel?: string;
  onPress?: () => void;
}

export interface FilterPillBarProps {
  configs: PillFilterConfig[];
  onSelect: (id: string, value: string) => void;
  hasActiveFilters?: boolean;
  onReset?: () => void;
}
