export const Palette = {
  white: "#FFFFFF",
  black: "#000000",
  transparent: "transparent",
  shadow: "#000000",

  systemBlue: "#007AFF",
  systemGreen: "#34C759",
  systemRed: "#FF3B30",
  systemGray: "#8E8E93",
  systemOrange: "#FF9500",
  systemPurple: "#AF52DE",
  systemPinkDark: "#FF375F",
  systemGreenDark: "#32D74B",
  systemYellowDark: "#FFD60A",

  mediumGray: "#666666",
  lightSeparator: "#E1E1E1",
  neutralBorder: "rgba(128, 128, 128, 0.2)",
  tableHeaderTint: "rgba(60, 60, 67, 0.03)",

  gold: "#FFD700",
  silver: "#C0C0C0",
  bronze: "#CD7F32",

  starredYellow: "#FFB340",
  pageIndicatorInactive: "#5A9AD4",
  reminderNotificationLight: "#FF231F7C",
} as const;

export const SwitchPalette = {
  trackOff: "#767577",
  trackOn: "#81b0ff",
  thumb: "#f4f3f4",
  iosBackground: "#3e3e3e",
} as const;

export const PlatformPalette = {
  red: "#FF3B30",
  white: "#8E8E93",
  blue: "#007AFF",
  stars: "#AF52DE",
  stripes: "#34C759",
  rogue: "#000000",
  green: "#1E8E3E",
  yellow: "#B08900",
  gold: "#B8860B",
  silver: "#7A7A7F",
  bronze: "#A05A2C",
  orange: "#E8590C",
  purple: "#6F42C1",
  pink: "#D6336C",
  black: "#000000",
  gray: "#6E6E73",
  brown: "#795548",
  teal: "#0B7A75",
  navy: "#1F3A93",
  maroon: "#800000",
  neutral: "#5C6370",
} as const;

export const MedalTint = {
  gold: "rgba(255,215,0,0.15)",
  silver: "rgba(192,192,192,0.15)",
  bronze: "rgba(205,127,50,0.15)",
} as const;

export const WhiteAlpha = {
  5: "rgba(255,255,255,0.05)",
  6: "rgba(255,255,255,0.06)",
  7: "rgba(255,255,255,0.07)",
  8: "rgba(255,255,255,0.08)",
  10: "rgba(255,255,255,0.1)",
  15: "rgba(255,255,255,0.15)",
  18: "rgba(255,255,255,0.18)",
  20: "rgba(255,255,255,0.2)",
  25: "rgba(255,255,255,0.25)",
  30: "rgba(255,255,255,0.3)",
  35: "rgba(255,255,255,0.35)",
  40: "rgba(255,255,255,0.4)",
  50: "rgba(255,255,255,0.5)",
  60: "rgba(255,255,255,0.6)",
  65: "rgba(255,255,255,0.65)",
  70: "rgba(255,255,255,0.7)",
  80: "rgba(255,255,255,0.8)",
  85: "rgba(255,255,255,0.85)",
  90: "rgba(255,255,255,0.9)",
  95: "rgba(255,255,255,0.95)",
} as const;

export const BlackAlpha = {
  15: "rgba(0,0,0,0.15)",
  25: "rgba(0,0,0,0.25)",
  35: "rgba(0,0,0,0.35)",
  40: "rgba(0,0,0,0.4)",
  45: "rgba(0,0,0,0.45)",
  50: "rgba(0,0,0,0.5)",
} as const;

export const WrappedPalette = {
  green: "#1DB954",
  greenLight: "#1ed760",
  midnight: "#1B1B2F",
  navy: "#162447",
  offlineBannerBackground: "rgba(255,165,0,0.2)",
  offlineBannerBorder: "rgba(255,165,0,0.4)",
} as const;

export const RecapCardPalette = {
  background: "#0A0A0F",
  goldMedalBorder: "rgba(255,215,0,0.35)",
  silverMedalBorder: "rgba(192,192,192,0.2)",
  bronzeMedalBorder: "rgba(205,127,50,0.2)",
} as const;

export const WrappedGradients = {
  slides: [
    ["#4A0E8F", "#9C27B0", "#C2185B"],
    ["#004D40", "#0D7377", "#14FFEC"],
    ["#B71C1C", "#D91A60", "#FF6F00"],
    ["#0D47A1", "#1565C0", "#00BCD4"],
    ["#BF360C", "#E65100", "#FF8F00"],
    ["#311B92", "#4527A0", "#7C4DFF"],
    [WrappedPalette.midnight, WrappedPalette.navy, WrappedPalette.green],
  ],
  searchBackground: [WrappedPalette.midnight, WrappedPalette.navy, "#0F3460"],
  greenButton: [WrappedPalette.green, WrappedPalette.greenLight],
} as const;

export const ShareSchedulePalette = {
  transparentAccent: "#BAE6FD",
  whiteHeaderRow: "#FAFAFA",
} as const;

export const SharePreviewPalette = {
  checkerLight: "#F0F0F0",
  checkerDark: "#D8D8D8",
  transparentCardBorder: "#DADADA",
} as const;
