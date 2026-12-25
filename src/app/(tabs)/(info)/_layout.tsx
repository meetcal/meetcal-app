import { useTabStackOptions } from "@/hooks/useStackScreenOptions";
import { Stack } from "expo-router";

export default function InfoLayout() {
  return <Stack screenOptions={{ ...useTabStackOptions(), title: "Info" }} />;
}
