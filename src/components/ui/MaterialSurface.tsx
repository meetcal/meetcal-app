import { useColorScheme } from "@/hooks/useColorScheme";
import { BlurView } from "expo-blur";
import React from "react";
import { Platform, View } from "react-native";

import type { MaterialSurfaceProps } from "./MaterialSurface.types";

export function MaterialSurface({
  fallbackColor,
  intensity = 40,
  style,
  children,
  ...rest
}: MaterialSurfaceProps) {
  const scheme = useColorScheme();

  if (Platform.OS !== "android") {
    return (
      <View style={[style, { backgroundColor: fallbackColor }]} {...rest}>
        {children}
      </View>
    );
  }

  return (
    <BlurView
      style={style}
      tint={scheme === "dark" ? "dark" : "light"}
      intensity={intensity}
      blurMethod="dimezisBlurView"
      {...rest}
    >
      {children}
    </BlurView>
  );
}
