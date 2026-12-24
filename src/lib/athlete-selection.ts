import type { AthleteRequest } from "@/lib/api/results-api";

export type LifterPick = Pick<AthleteRequest, "lifter" | "other">;

export type AthleteSelection = {
  key: string;
  isAutomatic: boolean;
  lifterPick: LifterPick | null;
};

export function automaticSelection(key: string): AthleteSelection {
  return { key, isAutomatic: true, lifterPick: null };
}

export function tappedSelection(current: AthleteSelection | null, key: string): AthleteSelection {
  if (current?.key !== key) return { key, isAutomatic: false, lifterPick: null };
  return current.isAutomatic ? { ...current, isAutomatic: false } : current;
}
