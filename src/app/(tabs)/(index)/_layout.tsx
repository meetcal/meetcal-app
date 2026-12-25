import { useTabStackOptions } from "@/hooks/useStackScreenOptions";
import { Stack } from "expo-router";

export default function IndexLayout() {
  return (
    <Stack screenOptions={{ ...useTabStackOptions(), headerShadowVisible: false }}>
      <Stack.Screen name="index" options={{ title: "Schedule" }} />
    </Stack>
  );
}
