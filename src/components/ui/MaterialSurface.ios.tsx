import {
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from "expo-glass-effect";
import React from "react";
import { View } from "react-native";

import type { MaterialSurfaceProps } from "./MaterialSurface.types";

export function MaterialSurface({
  fallbackColor,
  intensity: _intensity,
  style,
  children,
  ...rest
}: MaterialSurfaceProps) {
  if (!isGlassEffectAPIAvailable() || !isLiquidGlassAvailable()) {
    return (
      <View style={[style, { backgroundColor: fallbackColor }]} {...rest}>
        {children}
      </View>
    );
  }

  return (
    <GlassView
      style={style}
      glassEffectStyle="regular"
      colorScheme="auto"
      {...rest}
    >
      {children}
    </GlassView>
  );
}
