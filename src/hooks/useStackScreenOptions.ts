import { useIsTopInsetCovered } from "@/contexts/WindowInsetsContext";
import { useAppColors } from "@/hooks/useAppColors";

const WITHOUT_ANDROID_TOP_INSET = {
  unstable_nativeProps: { headerConfig: { disableTopInsetApplication: true } },
} as const;

export function useHeaderInsetOptions() {
  return useIsTopInsetCovered() ? WITHOUT_ANDROID_TOP_INSET : {};
}

export function useTabStackOptions() {
  const colors = useAppColors();
  return {
    ...useHeaderInsetOptions(),
    headerStyle: { backgroundColor: colors.headerBackground },
    headerTitleStyle: { color: colors.headerTitle },
  };
}
