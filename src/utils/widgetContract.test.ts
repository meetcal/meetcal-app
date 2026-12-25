import fs from "fs";
import path from "path";

import { platformColor } from "@/constants/Colors";
import { PlatformPalette } from "@/constants/Palette";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { buildDataWidgetPayloads, defaultWidgetSettings } from "@/utils/dataWidgets";
import { buildSavedWidgetRows } from "@/utils/savedWidget";
import {
  DATA_WIDGET_KINDS,
  DATA_WIDGET_PAYLOAD_FIELDS,
  DATA_WIDGET_PAYLOAD_KEYS,
  DATA_WIDGET_ROW_FIELDS,
  SAVED_WIDGET_ROW_FIELDS,
  WIDGET_APP_GROUP_ID,
  WIDGET_STORAGE_KEYS,
} from "@/utils/widgetContract";
import { itemAt } from "@/test-support/checked-access";

const ROOT = path.join(__dirname, "..", "..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

const SWIFT_SHARED = read("targets/SavedWidget/MeetCalSharedModels.swift");
const SWIFT_WIDGET = read("targets/SavedWidget/SavedWidget.swift");
const SWIFT_SHARED_STORE = read("plugins/ios-app-intents/SharedStore.swift");
const OBJC_MODULE = read("plugins/ios-saved-widget/SavedWidgetModule.m");
const KOTLIN_SAVED = read("widget/java/SavedWidgetProvider.kt");
const KOTLIN_DATA = read("widget/java/DataWidgetProvider.kt");
const KOTLIN_MODULE = read("widget/java/SavedWidgetModule.kt");
const KOTLIN_DATA_PROVIDERS = ["QualifyingTotals", "Standards", "IntlRankings"]
  .map((name) => read(`widget/java/${name}WidgetProvider.kt`))
  .join("\n");

function swiftStructBody(source: string, name: string): string {
  const match = new RegExp(`struct ${name}\\b[^{]*\\{([^}]*)\\}`).exec(source);
  if (!match) throw new Error(`struct ${name} not found`);
  return itemAt(match, 1);
}

function swiftLetNames(body: string): string[] {
  return Array.from(body.matchAll(/^\s*let\s+(\w+)\s*:/gm), (m) => itemAt(m, 1));
}

function kotlinReadKeys(source: string): string[] {
  return Array.from(
    source.matchAll(/\.opt(?:String|Int|Long|Double|Boolean|JSONArray|JSONObject)\(\s*"(\w+)"/g),
    (m) => itemAt(m, 1),
  );
}

function pairs(source: string, pattern: RegExp): Record<string, string> {
  return Object.fromEntries(Array.from(source.matchAll(pattern), (m) => [itemAt(m, 1), itemAt(m, 2)]));
}

function pairsThrough(names: Record<string, string>, values: Record<string, string>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(names).map(([key, name]) => [key, values[name]]));
}

function blockAfter(source: string, opening: string): string {
  const start = source.indexOf(opening);
  if (start === -1) throw new Error(`${opening} not found`);
  const indent = /[ ]*$/.exec(source.slice(0, start))?.[0] ?? "";
  const end = source.indexOf(`\n${indent}}`, start);
  if (end === -1) throw new Error(`${opening} is not closed`);
  return source.slice(start + opening.length, end).replace(/\s+/g, " ").trim();
}

const SWIFT_KEYS = pairs(blockAfter(SWIFT_SHARED, "enum Key {"), /static let (\w+) = "([^"]*)"/g);
const OBJC_KEYS = pairs(OBJC_MODULE, /static NSString \*const (MeetCal\w+Key) = @"([^"]*)";/g);
const KOTLIN_SAVED_KEYS = pairs(KOTLIN_SAVED, /const val (KEY_\w+) = "([^"]*)"/g);
const KOTLIN_DATA_KEYS = pairs(KOTLIN_DATA, /const val (KEY_\w+) = "([^"]*)"/g);

const DATA_WIDGET_STORAGE = Object.fromEntries(
  DATA_WIDGET_PAYLOAD_KEYS.map((key) => [key, WIDGET_STORAGE_KEYS[key]]),
);
const STORAGE_BY_DATA_WIDGET_KIND = {
  QualifyingTotalsWidget: WIDGET_STORAGE_KEYS.qualifyingTotals,
  StandardsWidget: WIDGET_STORAGE_KEYS.standards,
  InternationalRankingsWidget: WIDGET_STORAGE_KEYS.intlRankings,
};

function sorted(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort();
}

const fullSession: SavedSession = {
  id: "s1",
  meet: "Test Meet" as SavedSession["meet"],
  sessionNumber: 3,
  platform: "Red",
  weightClass: "89kg",
  startTime: "9:00 AM",
  weighInTime: "7:00 AM",
  date: "2026-06-20",
};

describe("saved-session row contract", () => {
  it("JS writes exactly the documented fields when every field resolves", () => {
    const row = itemAt(buildSavedWidgetRows([fullSession], "America/Denver"), 0);
    expect(sorted(Object.keys(row))).toEqual(sorted(SAVED_WIDGET_ROW_FIELDS));
  });

  it("the Swift row model decodes every field JS writes, and nothing else", () => {
    const body = swiftStructBody(SWIFT_SHARED, "MeetCalSharedSavedSessionRow");
    expect(sorted(swiftLetNames(body))).toEqual(sorted(SAVED_WIDGET_ROW_FIELDS));
  });

  it("the Swift fields a row may lack are optional, so decoding never fails on them", () => {
    const body = swiftStructBody(SWIFT_SHARED, "MeetCalSharedSavedSessionRow");
    for (const field of ["platformColor", "start_at_ms", "day_label", "time_zone"]) {
      expect(body).toMatch(new RegExp(`let ${field}: \\w+\\?`));
    }
  });

  it("Kotlin reads only documented fields, including the start instant", () => {
    const keys = kotlinReadKeys(KOTLIN_SAVED);
    for (const key of keys) {
      expect(SAVED_WIDGET_ROW_FIELDS).toContain(key);
    }
    expect(keys).toEqual(expect.arrayContaining(["start_at_ms", "start_time", "day_label"]));
  });

  it.each(["Red", "Gold", "Red 2", "Platform 3"])("carries the app's color for %s", (platform) => {
    const row = itemAt(buildSavedWidgetRows([{ ...fullSession, platform }], "America/Denver"), 0);
    expect(row.platformColor).toBe(platformColor(platform));
  });

  it("every platform color has the #RRGGBB form both widgets parse", () => {
    for (const color of Object.values(PlatformPalette)) {
      expect(color).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it("both widgets draw the color they are given", () => {
    expect(kotlinReadKeys(KOTLIN_SAVED)).toContain("platformColor");
    expect(KOTLIN_SAVED).toContain("val chipColor = session.platformColor ?: colorOfRowStoredWithoutOne(context, session.platform)");
    expect(KOTLIN_SAVED).toContain('chipColor?.let { setInt(R.id.platform_chip, "setColorFilter", it) }');
    expect(SWIFT_WIDGET).toContain("MeetCalPlatforms.color(session.platform, appColor: session.platformColor)");
  });

  it("Android draws a row an earlier app version stored without a color in the app's color", () => {
    const resourceOf = pairs(KOTLIN_SAVED, /"(\w+)" -> R\.color\.(platform_\w+)/g);
    const hexOf = pairs(read("widget/res/values/platform_colors.xml"), /<color name="(platform_\w+)">(#[0-9A-F]{6})<\/color>/g);
    const drawn = pairsThrough(resourceOf, hexOf);
    const named = Object.keys(PlatformPalette).filter((name) => name !== "neutral");
    expect(Object.keys(drawn).sort()).toEqual([...named, "grey"].sort());
    for (const [platform, hex] of Object.entries(drawn)) expect(hex).toBe(platformColor(platform));
    expect(Object.keys(hexOf)).toHaveLength(named.length);
    expect(KOTLIN_SAVED).toContain("when (platform.trim().split(WHITESPACE).first().lowercase(Locale.ROOT)) {");
    expect(platformColor("Red 2")).toBe(platformColor("red"));
  });

  it("the Android chip of a row without a color, on a platform it does not know, is the app's neutral one", () => {
    const colors = read("widget/res/values/widget_colors.xml");
    expect(colors).toContain(`<color name="widget_chip_neutral">${PlatformPalette.neutral}</color>`);
    expect(read("widget/res/layout/widget_row_saved.xml")).toContain("@drawable/widget_chip_neutral");
  });

  it("Swift turns the start's milliseconds into the seconds Date takes", () => {
    expect(SWIFT_SHARED).toContain("startAt: row.start_at_ms.map { Date(timeIntervalSince1970: $0 / 1000) }");
  });

  it("Kotlin keeps the start in milliseconds, the unit of the clock it compares with", () => {
    expect(KOTLIN_SAVED).toContain('val startAtRaw = obj.optDouble("start_at_ms", Double.NaN)');
    expect(KOTLIN_SAVED).toContain("val startAtMs = if (startAtRaw.isNaN()) null else startAtRaw.toLong()");
    expect(KOTLIN_SAVED).toContain("val now = System.currentTimeMillis()");
  });

  it("both widgets count a session as started from its start instant on, and hide it then", () => {
    expect(blockAfter(SWIFT_SHARED, "func hasStarted(at now: Date) -> Bool {")).toBe(
      "guard let startAt else { return false } return startAt <= now",
    );
    expect(SWIFT_SHARED).toContain(".filter { !$0.hasStarted(at: now) }");
    expect(blockAfter(KOTLIN_SAVED, "fun hasStarted(now: Long): Boolean {")).toBe(
      "val start = startAtMs ?: return false return start <= now",
    );
    expect(KOTLIN_SAVED).toContain(".filter { !it.hasStarted(now) }");
  });

  it("no native side parses the display time as a 24-hour clock", () => {
    for (const source of [SWIFT_SHARED, SWIFT_WIDGET, KOTLIN_SAVED]) {
      expect(source).not.toContain("HH:mm:ss");
    }
  });
});

describe("data widget payload contract", () => {
  const payloads = buildDataWidgetPayloads(
    {
      totalsData: { Nationals: { Senior: { Men: { "89": 300 } } } },
      standardsData: {
        u15: { men: [], women: [] },
        youth: { men: [], women: [] },
        junior: { men: [], women: [] },
        senior: { men: [{ weightClass: "89", a: 330, b: 310 }], women: [] },
      },
      intlRankings: [
        {
          meet: "Worlds",
          ranking: 1,
          name: "A Lifter",
          weightClass: "89",
          total: 350,
          percentA: 101,
          gender: "Men",
          ageCategory: "Senior",
        },
      ],
    } as unknown as Parameters<typeof buildDataWidgetPayloads>[0],
    { ...defaultWidgetSettings, intlRankings: { meet: "Worlds", ageCategory: "Senior", gender: "Men" } },
  );

  it("JS writes one payload per documented key, with the documented fields", () => {
    expect(sorted(Object.keys(payloads))).toEqual(sorted(DATA_WIDGET_PAYLOAD_KEYS));
    for (const key of DATA_WIDGET_PAYLOAD_KEYS) {
      expect(sorted(Object.keys(payloads[key]))).toEqual(sorted(DATA_WIDGET_PAYLOAD_FIELDS));
      for (const row of payloads[key].rows) {
        for (const field of Object.keys(row)) {
          expect(DATA_WIDGET_ROW_FIELDS).toContain(field);
        }
      }
    }
  });

  it("the Swift payload and row models match the documented fields", () => {
    expect(sorted(swiftLetNames(swiftStructBody(SWIFT_SHARED, "MeetCalSharedDataPayload")))).toEqual(
      sorted(DATA_WIDGET_PAYLOAD_FIELDS),
    );
    expect(sorted(swiftLetNames(swiftStructBody(SWIFT_SHARED, "MeetCalSharedDataRow")))).toEqual(
      sorted(DATA_WIDGET_ROW_FIELDS),
    );
  });

  it("Kotlin reads only documented payload and row fields", () => {
    const documented = [...DATA_WIDGET_PAYLOAD_FIELDS, ...DATA_WIDGET_ROW_FIELDS] as string[];
    for (const key of kotlinReadKeys(KOTLIN_DATA)) {
      expect(documented).toContain(key);
    }
  });

  it("both native writers store each payload under its own key", () => {
    const objcMap = pairs(OBJC_MODULE, /@"(\w+)": (MeetCal\w+Key)\b/g);
    expect(pairsThrough(objcMap, OBJC_KEYS)).toEqual(DATA_WIDGET_STORAGE);

    const kotlinMap = pairs(KOTLIN_MODULE, /"(\w+)" to DataWidgetProvider\.(KEY_\w+)/g);
    expect(pairsThrough(kotlinMap, KOTLIN_DATA_KEYS)).toEqual(DATA_WIDGET_STORAGE);
  });

  it("each data widget reads its own payload", () => {
    const swiftWidgets = pairs(
      SWIFT_WIDGET,
      /let kind: String = "(\w+)"(?:(?!let kind)[\s\S])*?defaultsKey: MeetCalShared\.Key\.(\w+)/g,
    );
    expect(pairsThrough(swiftWidgets, SWIFT_KEYS)).toEqual(STORAGE_BY_DATA_WIDGET_KIND);

    const kotlinKinds = pairs(KOTLIN_MODULE, /"(\w+)" to (\w+)::class\.java/g);
    const kotlinProviders = pairs(
      KOTLIN_DATA_PROVIDERS,
      /class (\w+) : DataWidgetProvider\(\)[\s\S]*?prefsKey = (KEY_\w+)/g,
    );
    const { SavedWidget: savedProvider, ...dataKinds } = pairsThrough(kotlinKinds, {
      SavedWidgetProvider: "saved",
      ...pairsThrough(kotlinProviders, KOTLIN_DATA_KEYS),
    });
    expect(savedProvider).toBe("saved");
    expect(dataKinds).toEqual(STORAGE_BY_DATA_WIDGET_KIND);
  });
});

describe("storage keys and App Group", () => {
  it("each Swift shared key has the value of the same JS key", () => {
    expect(SWIFT_KEYS).toEqual(WIDGET_STORAGE_KEYS);
  });

  it("each Obj-C and Kotlin key has the value of the same JS key", () => {
    expect(OBJC_KEYS).toEqual({
      MeetCalSelectedMeetKey: WIDGET_STORAGE_KEYS.selectedMeet,
      MeetCalSavedSessionsKey: WIDGET_STORAGE_KEYS.savedSessions,
      MeetCalQualifyingTotalsKey: WIDGET_STORAGE_KEYS.qualifyingTotals,
      MeetCalStandardsKey: WIDGET_STORAGE_KEYS.standards,
      MeetCalIntlRankingsKey: WIDGET_STORAGE_KEYS.intlRankings,
      MeetCalEntitlementHintKey: WIDGET_STORAGE_KEYS.entitlementHint,
    });
    expect(KOTLIN_SAVED_KEYS).toEqual({
      KEY_SELECTED_MEET: WIDGET_STORAGE_KEYS.selectedMeet,
      KEY_SESSIONS_JSON: WIDGET_STORAGE_KEYS.savedSessions,
    });
    expect(KOTLIN_DATA_KEYS).toEqual({
      KEY_QUALIFYING: WIDGET_STORAGE_KEYS.qualifyingTotals,
      KEY_STANDARDS: WIDGET_STORAGE_KEYS.standards,
      KEY_INTL: WIDGET_STORAGE_KEYS.intlRankings,
      KEY_ENTITLEMENT_HINT: WIDGET_STORAGE_KEYS.entitlementHint,
    });
  });

  it("both native writers store the selected meet and the sessions under their own keys", () => {
    expect(OBJC_MODULE).toContain('setObject:(selectedMeet ?: @"") forKey:MeetCalSelectedMeetKey');
    expect(OBJC_MODULE).toContain("setObject:data forKey:MeetCalSavedSessionsKey");
    expect(KOTLIN_MODULE).toContain('KEY_SELECTED_MEET, selectedMeet ?: ""');
    expect(KOTLIN_MODULE).toContain('KEY_SESSIONS_JSON, sessionsJson ?: "[]"');
  });

  it("every iOS reader and writer uses one App Group id", () => {
    expect(SWIFT_SHARED).toContain(`appGroupIdentifier = "${WIDGET_APP_GROUP_ID}"`);
    expect(OBJC_MODULE).toContain(`@"${WIDGET_APP_GROUP_ID}"`);
    expect(read("targets/SavedWidget/expo-target.config.js")).toContain(`'${WIDGET_APP_GROUP_ID}'`);
    expect(read("app.config.js")).toContain(`'${WIDGET_APP_GROUP_ID}'`);
    expect(SWIFT_WIDGET).not.toContain("group.com.");
    expect(SWIFT_SHARED_STORE).not.toContain("group.com.");
  });

  it("both native writers store the entitlement hint JS sends, under the key Siri reads", () => {
    expect(read("src/utils/dataWidgets.ts")).toContain("module.updateEntitlementHint(");
    expect(OBJC_MODULE).toMatch(/RCT_EXPORT_METHOD\(updateEntitlementHint:\(BOOL\)/);
    expect(OBJC_MODULE).toContain("forKey:MeetCalEntitlementHintKey");
    expect(KOTLIN_MODULE).toMatch(/fun updateEntitlementHint\(isSubscribed: Boolean\)/);
    expect(KOTLIN_MODULE).toContain("KEY_ENTITLEMENT_HINT");
    expect(SWIFT_SHARED).toContain("defaults.bool(forKey: Key.entitlementHint)");
  });

  it("the native saved-session clear leaves the data widgets alone", () => {
    const objcClear = /RCT_EXPORT_METHOD\(clearSavedWidget\)\s*\{([\s\S]*?)\n\}/.exec(OBJC_MODULE)?.[1];
    expect(objcClear).toBeDefined();
    expect(objcClear).not.toMatch(/QualifyingTotals|Standards|IntlRankings/);

    const kotlinClear = /fun clearSavedWidget\(\)\s*\{([\s\S]*?)\n {2}\}/.exec(KOTLIN_MODULE)?.[1];
    expect(kotlinClear).toBeDefined();
    expect(kotlinClear).not.toMatch(/KEY_QUALIFYING|KEY_STANDARDS|KEY_INTL|DataWidgetProvider/);
  });
});

describe("installed widget kinds", () => {
  it.each(DATA_WIDGET_KINDS)("names the %s widget as both platforms report it", (kind) => {
    expect(SWIFT_WIDGET).toContain(`let kind: String = "${kind}"`);
    expect(KOTLIN_MODULE).toContain(`"${kind}" to `);
  });

  it("asks WidgetKit through the module's reloader class", () => {
    expect(OBJC_MODULE).toContain("RCT_EXPORT_METHOD(installedWidgetKinds:");
    expect(read("plugins/ios-saved-widget/MeetCalWidgetReloader.swift")).toContain("@objc(currentWidgetKinds:)");
  });
});
