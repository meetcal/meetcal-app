import { stackHeaderOptions } from "@/lib/stack-header-options";
import { Stack } from "expo-router";
import React from "react";

import { useAppColors } from "@/hooks/useAppColors";

export function FallbackHeader({ title = "" }: { title?: string }) {
  const colors = useAppColors();
  return (
    <Stack.Screen
      options={{
        ...stackHeaderOptions(colors),
        title,
        headerTitle: undefined,
      }}
    />
  );
}
