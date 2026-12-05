import { useMemo } from "react";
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
