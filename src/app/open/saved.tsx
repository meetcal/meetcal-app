import { useRedirectIntoTabs } from "@/hooks/useRedirectIntoTabs";

export default function OpenSavedScreen() {
  useRedirectIntoTabs("/(tabs)/(saved)");
  return null;
}
