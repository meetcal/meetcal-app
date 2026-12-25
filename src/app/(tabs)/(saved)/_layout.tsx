import { useTabStackOptions } from "@/hooks/useStackScreenOptions";
import { Stack } from "expo-router";

export default function SavedLayout() {
  return <Stack screenOptions={{ ...useTabStackOptions(), title: "Saved" }} />;
}
