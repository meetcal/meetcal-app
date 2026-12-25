import { useTabStackOptions } from "@/hooks/useStackScreenOptions";
import { Stack } from "expo-router";

export default function StartListLayout() {
  return <Stack screenOptions={{ ...useTabStackOptions(), title: "Start List" }} />;
}
