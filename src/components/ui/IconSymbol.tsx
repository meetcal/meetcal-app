import { Ionicons } from "@expo/vector-icons";
import React from "react";

import { ioniconForSfSymbol, type AppIconName } from "./ionicon-for-sf-symbol";

type IconSymbolProps = {
  name: AppIconName;
  size: number;
  color: string;
};

export function IconSymbol({ name, size, color }: IconSymbolProps) {
  return <Ionicons name={ioniconForSfSymbol[name]} size={size} color={color} />;
}
