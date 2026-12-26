import fs from "fs";
import path from "path";

import { platformColor } from "@/constants/Colors";
import { PLATFORM_SORT_ORDER } from "@/constants/platform-sort";
import { normalizePlatformKey } from "@/lib/athletes";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { parseWatchChanges } from "@/lib/watch-changes";
import { buildWatchSnapshotContent } from "@/lib/watch-snapshot";
import { itemAt } from "@/test-support/checked-access";
import {
  WATCH_CHANGE_FIELDS,
  WATCH_CHANGE_OPS,
  WATCH_CHANGES_EVENT,
  WATCH_MESSAGE_KEYS,
  WATCH_SNAPSHOT_FIELDS,
} from "@/utils/watchContract";
import { buildSavedWidgetRows, MAX_WIDGET_SESSIONS } from "@/utils/savedWidget";
import { WIDGET_APP_GROUP_ID } from "@/utils/widgetContract";

const ROOT = path.join(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

const MODELS = read("targets/MeetCalWatch/Shared/WatchSyncModels.swift");
const WATCH_STORE = read("targets/MeetCalWatch/WatchStore.swift");
const PHONE_BRIDGE = read("plugins/ios-watch-sync/WatchSync.swift");
const PHONE_MODULE = read("plugins/ios-watch-sync/WatchSyncModule.m");
const PLATFORMS = read("targets/SavedWidget/MeetCalPlatforms.swift");

function structFields(name: string): string[] {
  const body = new RegExp(`struct ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(MODELS)?.[1];
  if (body === undefined) throw new Error(`struct ${name} not found`);
  return Array.from(body.matchAll(/^ {4}let (\w+):/gm), (match) => itemAt(match, 1));
}

const session: SavedSession = {
  id: "Test-Meet-3-Red",
  meet: "Test Meet",
  sessionNumber: 3,
  platform: "Red",
  weightClass: "89kg",
  startTime: "9:00 AM",
  weighInTime: "7:00 AM",
  date: "2026-06-20",
};

describe("what the iPhone sends the watch", () => {
  const content = buildWatchSnapshotContent({
    userId: "user_1",
    selectedMeet: "Test Meet",
    timeZone: "America/Denver",
    savedSessions: [session, { ...session, id: "other", meet: "Other Meet" }],
    handledChangeIds: ["c1"],
  });

  it("has exactly the documented fields, which the watch decodes", () => {
    expect(["sent_at_ms", ...Object.keys(content)].sort()).toEqual([...WATCH_SNAPSHOT_FIELDS].sort());
    expect(structFields("WatchSnapshot").sort()).toEqual([...WATCH_SNAPSHOT_FIELDS].sort());
  });

  it("uses the shared session fields without repeating widget metadata", () => {
    const fixture: unknown = JSON.parse(read("scripts/siri-wire/watch.json"));
    expect({ sent_at_ms: 1000, ...content }).toEqual(fixture);
  });

  it("sends every saved session even past the phone widget display limit", () => {
    const rows = Array.from({ length: MAX_WIDGET_SESSIONS + 1 }, (_, i) => ({
      ...session, id: String(i), sessionNumber: i + 1,
    }));
    const snapshot = buildWatchSnapshotContent({
      userId: "user_1", selectedMeet: session.meet, timeZone: "America/Denver",
      savedSessions: rows, handledChangeIds: ["last"],
    });
    expect(buildSavedWidgetRows(rows, "America/Denver")).toHaveLength(MAX_WIDGET_SESSIONS);
    expect(snapshot.saved_sessions.map((row) => row.session_number)).toEqual(rows.map((row) => row.sessionNumber));
    expect(snapshot.handled_changes).toEqual(["last"]);
  });

  it("holds no sessions once the account is signed out", () => {
    const signedOut = buildWatchSnapshotContent({
      userId: null,
      selectedMeet: "Test Meet",
      timeZone: "America/Denver",
      savedSessions: [session],
      handledChangeIds: [],
    });
    expect(signedOut.user_id).toBeNull();
    expect(signedOut.saved_sessions).toEqual([]);
  });
});

describe("what the watch sends the iPhone", () => {
  it("has exactly the documented fields and operations", () => {
    expect(structFields("WatchChange").sort()).toEqual([...WATCH_CHANGE_FIELDS].sort());
    const ops = Array.from(MODELS.matchAll(/^ {8}case (\w+)$/gm), (match) => itemAt(match, 1));
    expect(ops).toEqual([...WATCH_CHANGE_OPS]);
  });

  it("is read by the parser field for field", () => {
    const change = {
      id: "c1",
      user_id: "user_1",
      op: "save",
      meet: "Test Meet",
      session_number: 3,
      platform: "Red",
      changed_at_ms: 5,
    };
    expect(Object.keys(change).sort()).toEqual([...WATCH_CHANGE_FIELDS].sort());
    expect(parseWatchChanges(JSON.stringify([change]))).toEqual([change]);
  });
});

describe("message names", () => {
  it("are the same on the iPhone, the watch and in JavaScript", () => {
    for (const source of [WATCH_STORE, PHONE_BRIDGE]) {
      expect(source).toContain(`snapshotKey = "${WATCH_MESSAGE_KEYS.snapshot}"`);
      expect(source).toContain(`changesKey = "${WATCH_MESSAGE_KEYS.changes}"`);
    }
    expect(PHONE_BRIDGE).toContain(`changesEvent = "${WATCH_CHANGES_EVENT}"`);
    expect(PHONE_MODULE).toContain("updateSnapshot:(NSString *)snapshot");
    expect(PHONE_MODULE).toContain("receivedChanges:(RCTPromiseResolveBlock)resolve");
  });

  it("use one App Group in the watch app and its complication", () => {
    for (const target of ["MeetCalWatch", "MeetCalComplications"]) {
      expect(read(`targets/${target}/expo-target.config.js`)).toContain(`'${WIDGET_APP_GROUP_ID}'`);
    }
  });
});

describe("platforms in Swift", () => {
  const hexOf = (value: string) => `#${value.toUpperCase()}`;
  const swiftColors = Array.from(
    PLATFORMS.matchAll(/"(\w+)": 0x([0-9A-Fa-f]{6})/g),
    (match): [string, string] => [itemAt(match, 1), hexOf(itemAt(match, 2))],
  );

  it("have the app's colors", () => {
    expect(swiftColors.length).toBeGreaterThan(PLATFORM_SORT_ORDER.length);
    for (const [platform, color] of swiftColors) {
      expect([platform, platformColor(platform).toUpperCase()]).toEqual([platform, color]);
    }
    const neutral = itemAt(/neutralHex: UInt32 = 0x([0-9A-Fa-f]{6})/.exec(PLATFORMS) ?? [], 1);
    expect(hexOf(neutral)).toBe(platformColor("Platform 3").toUpperCase());
  });

  it("name every platform the app colors", () => {
    const source = read("src/constants/Colors.ts");
    const table = /PLATFORM_COLOR_BY_KEY[^{]*\{([^}]*)\}/.exec(source)?.[1] ?? "";
    const appKeys = Array.from(table.matchAll(/^\s*(\w+):/gm), (match) => itemAt(match, 1));
    expect(swiftColors.map(([platform]) => platform).sort()).toEqual(appKeys.sort());
  });

  it("sort in the app's order", () => {
    const order = /sortOrder = \[([^\]]*)\]/.exec(PLATFORMS)?.[1] ?? "";
    const swiftOrder = Array.from(order.matchAll(/"(\w+)"/g), (match) => itemAt(match, 1));
    expect(swiftOrder).toEqual(PLATFORM_SORT_ORDER.map((platform) => normalizePlatformKey(platform)));
  });
});
