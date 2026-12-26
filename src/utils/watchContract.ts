import type { SavedSessionRow } from "@/utils/widgetContract";

export const WATCH_MESSAGE_KEYS = {
  snapshot: "snapshot",
  changes: "changes",
} as const;

export const WATCH_CHANGES_EVENT = "WatchChanges";

export const WATCH_SNAPSHOT_FIELDS = [
  "sent_at_ms",
  "user_id",
  "selected_meet",
  "time_zone",
  "saved_sessions",
  "handled_changes",
] as const;

export type WatchSnapshot = {
  sent_at_ms: number;
  user_id: string | null;
  selected_meet: string | null;
  time_zone: string | null;
  saved_sessions: SavedSessionRow[];
  handled_changes: string[];
};

export const WATCH_CHANGE_FIELDS = [
  "id",
  "user_id",
  "op",
  "meet",
  "session_number",
  "platform",
  "changed_at_ms",
] as const;

export const WATCH_CHANGE_OPS = ["save", "remove"] as const;

export type WatchChangeOp = (typeof WATCH_CHANGE_OPS)[number];

export type WatchChange = {
  id: string;
  user_id: string;
  op: WatchChangeOp;
  meet: string;
  session_number: number;
  platform: string;
  changed_at_ms: number;
};
