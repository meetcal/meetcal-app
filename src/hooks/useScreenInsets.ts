import { athletePaneLayout, type AthletePaneLayout } from "@/lib/athlete-pane";
import { usableWidth, type WindowSpan } from "@/lib/window-span";
import { useMemo } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export type HorizontalInsets = {
  paddingLeft: number;
  paddingRight: number;
};

export function useScreenHorizontalInsets(): HorizontalInsets {
  const insets = useSafeAreaInsets();
  return useMemo(
    () => ({ paddingLeft: insets.left, paddingRight: insets.right }),
    [insets.left, insets.right],
  );
}

function useWindowSpan(): WindowSpan {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return { windowWidth: width, insetLeft: insets.left, insetRight: insets.right };
}

export function useUsableWidth(): number {
  return Math.max(1, usableWidth(useWindowSpan()));
}

export function useAthletePaneLayout(athletes: { hasAthletes: boolean }): AthletePaneLayout {
  return athletePaneLayout(useWindowSpan(), athletes);
}
