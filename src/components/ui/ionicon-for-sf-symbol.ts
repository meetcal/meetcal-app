import type { Ionicons } from "@expo/vector-icons";
import type { SymbolViewProps } from "expo-symbols";
import type React from "react";

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

export const ioniconForSfSymbol = {
  "arrow.clockwise": "refresh",
  "arrow.down.circle": "arrow-down-circle",
  "arrow.up.arrow.down": "swap-vertical",
  bookmark: "bookmark",
  "bookmark.fill": "bookmark",
  calendar: "calendar",
  "chart.bar.fill": "stats-chart",
  checkmark: "checkmark",
  "checkmark.circle.fill": "checkmark-circle",
  "chevron.down": "chevron-down",
  "chevron.left": "chevron-back",
  "chevron.right": "chevron-forward",
  "crown.fill": "diamond",
  "info.circle.fill": "information-circle",
  "list.bullet": "list",
  lock: "lock-closed",
  "lock.fill": "lock-closed",
  magnifyingglass: "search",
  "person.3.fill": "people",
  "person.circle.fill": "person-circle-sharp",
  photo: "image",
  plus: "add",
  "scalemass.fill": "barbell",
  "square.and.arrow.down": "download",
  "square.and.arrow.up": "share-outline",
  star: "star-outline",
  "star.fill": "star",
  trash: "trash",
  "wifi.slash": "cloud-offline",
  xmark: "close",
  "xmark.circle.fill": "close-circle",
} as const satisfies Partial<Record<Extract<SymbolViewProps["name"], string>, IoniconName>>;

export type AppIconName = keyof typeof ioniconForSfSymbol;
