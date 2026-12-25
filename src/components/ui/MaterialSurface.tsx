import React from "react";
import { View } from "react-native";

import type { MaterialSurfaceProps } from "./MaterialSurface.types";

export function MaterialSurface({ fallbackColor, style, children, ...rest }: MaterialSurfaceProps) {
  return (
    <View style={[style, { backgroundColor: fallbackColor }]} {...rest}>
      {children}
    </View>
  );
}
