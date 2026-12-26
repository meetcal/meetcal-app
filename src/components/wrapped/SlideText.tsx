import React from "react";
import { Text, type TextProps } from "react-native";

const SLIDE_MAX_FONT_SCALE = 1.1;

export function SlideText(props: TextProps) {
  return <Text maxFontSizeMultiplier={SLIDE_MAX_FONT_SCALE} {...props} />;
}
