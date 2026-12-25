import React from "react";
import { Text, type TextProps } from "react-native";

export function ImageText(props: TextProps) {
  return <Text allowFontScaling={false} {...props} />;
}
