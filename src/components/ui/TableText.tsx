import { ThemedText, type ThemedTextProps } from "@/components/ui/ThemedText";
import React from "react";

const NAME_MAX_FONT_SCALE = 1.8;
const VALUE_MAX_FONT_SCALE = 1.3;

export function TableValue(props: ThemedTextProps) {
  return (
    <ThemedText
      numberOfLines={1}
      adjustsFontSizeToFit
      maxFontSizeMultiplier={VALUE_MAX_FONT_SCALE}
      {...props}
    />
  );
}

export function TableName(props: ThemedTextProps) {
  return <ThemedText maxFontSizeMultiplier={NAME_MAX_FONT_SCALE} {...props} />;
}
