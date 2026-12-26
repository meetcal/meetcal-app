import React from "react";
import { Text, type TextProps, View, type ViewProps } from "react-native";
import { wrappedStyles } from "@/components/wrapped/wrapped-styles";
import { WrappedPalette } from "@/constants/Palette";
import { createOptionalContext } from "@/contexts/createRequiredContext";

const SLIDE_MAX_FONT_SCALE = 1.1;

const [PosterLayout, usePosterLayout] = createOptionalContext<{ scale: number; wide: boolean; waiting: boolean }>();
export { PosterLayout, usePosterLayout };

export function PosterArt({ style, children }: ViewProps) {
  const wide = usePosterLayout()?.wide;
  return (
    <>
      {wide && <View style={{ height: 44 }} />}
      <View style={[wrappedStyles.art, wide && wrappedStyles.sideArt, style]}>{children}</View>
    </>
  );
}

export function SlideText({
  size = 17,
  color = WrappedPalette.paper,
  style,
  ...props
}: TextProps & {
  size?: number;
  color?: string;
}) {
  const fontSize = Math.round(size * (usePosterLayout()?.scale ?? 1));
  return (
    <Text
      maxFontSizeMultiplier={SLIDE_MAX_FONT_SCALE}
      numberOfLines={1}
      adjustsFontSizeToFit
      style={[
        {
          fontSize,
          color,
          fontWeight: size >= 28 ? "900" : "700",
          letterSpacing: size >= 28 ? -fontSize * 0.045 : 0,
          includeFontPadding: false,
        },
        style,
      ]}
      {...props}
    />
  );
}
