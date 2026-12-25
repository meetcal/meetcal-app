export const WIDGET_APP_GROUP_ID = "group.com.memohnsen.meetcal";

export const DATA_WIDGET_KINDS = ["QualifyingTotalsWidget", "StandardsWidget", "InternationalRankingsWidget"] as const;

export const WIDGET_STORAGE_KEYS = {
  selectedMeet: "selectedMeet",
  savedSessions: "savedSessions",
  qualifyingTotals: "qualifyingTotalsWidgetData",
  standards: "standardsWidgetData",
  intlRankings: "intlRankingsWidgetData",
  entitlementHint: "premiumEntitlementHint",
} as const;

export const SAVED_WIDGET_ROW_FIELDS = [
  "id",
  "meet",
  "platform",
  "platformColor",
  "session_number",
  "start_time",
  "start_at_ms",
  "weigh_in_time",
  "weight_class",
  "date",
  "day_label",
  "time_zone",
  "url",
] as const;

export type SavedWidgetRowField = (typeof SAVED_WIDGET_ROW_FIELDS)[number];

export type SavedWidgetRow = {
  id: string;
  meet: string;
  platform: string;
  platformColor: string;
  session_number: number;
  start_time: string;
  start_at_ms?: number;
  weigh_in_time: string;
  weight_class: string;
  date: string;
  day_label?: string;
  time_zone?: string;
  url: string;
};

export const DATA_WIDGET_PAYLOAD_KEYS = [
  "qualifyingTotals",
  "standards",
  "intlRankings",
] as const;

export type DataWidgetPayloadKey = (typeof DATA_WIDGET_PAYLOAD_KEYS)[number];

export const DATA_WIDGET_PAYLOAD_FIELDS = [
  "title",
  "subtitle",
  "emptyMessage",
  "linkURL",
  "maxRows",
  "rows",
] as const;

export const DATA_WIDGET_ROW_FIELDS = [
  "leading",
  "title",
  "trailing",
  "subtitle",
] as const;
