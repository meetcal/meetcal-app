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
    expect(KOTLIN_SAVED).toContain('session.platformColor?.let { setInt(R.id.platform_chip, "setColorFilter", it) }');
    expect(SWIFT_WIDGET).toContain("MeetCalPlatforms.color(session.platform, appColor: session.platformColor)");
  });

  it("the Android chip of a row without a color is the app's neutral one", () => {
    const colors = read("widget/res/values/widget_colors.xml");
    expect(colors).toContain(`<color name="widget_chip_neutral">${PlatformPalette.neutral}</color>`);
    expect(read("widget/res/layout/widget_row_saved.xml")).toContain("@drawable/widget_chip_neutral");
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

  it("both native writers map every payload key", () => {
    for (const key of DATA_WIDGET_PAYLOAD_KEYS) {
      expect(OBJC_MODULE).toContain(`@"${key}"`);
      expect(KOTLIN_MODULE).toContain(`"${key}"`);
    }
  });
});

describe("storage keys and App Group", () => {
  it("the Swift shared keys match the JS keys", () => {
    for (const value of Object.values(WIDGET_STORAGE_KEYS)) {
      expect(SWIFT_SHARED).toContain(`= "${value}"`);
    }
  });

  it("the Obj-C writer and the Kotlin providers use the same keys", () => {
    for (const value of Object.values(WIDGET_STORAGE_KEYS)) {
      expect(OBJC_MODULE).toContain(`@"${value}"`);
      expect(KOTLIN_SAVED + KOTLIN_DATA).toContain(`"${value}"`);
    }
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
