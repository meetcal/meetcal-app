import { isRecord } from "@/lib/is-record";
import { filterSummary } from "@/lib/filter-summary";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { NativeModules, Platform } from "react-native";

import {
  defaultQualifyingEvent,
  pickOption,
  qualifyingAgeGroups,
  rankingAgeCategories,
  rankingGenders,
  rankingMeets,
  selectQualifyingTotals,
  selectStandards,
} from "@/lib/comp-data-filters";
import { categoriesFromTotals, type QualifyingTotalsData } from "@/lib/database/fetch-qualifying-totals";
import { computeDefaultRankingFilters, filterIntlRankings } from "@/lib/rankings-filters";
import { IntlRanking } from "@/lib/database/fetchIntlRankings";
import { formatAgeGroupLabel } from "@/lib/sortAgeGroups";
import { formatReferenceKg } from "@/lib/reference-values";
import { StandardsData } from "@/types/standards";
import {
  createAppDeepLink,
  createIntlRankingsDeepLink,
  createQualifyingTotalsDeepLink,
  createStandardsDeepLink,
  DEEP_LINKS,
} from "@/utils/deepLinks";
import { devLog } from "@/lib/logger";
import type { DataWidgetPayloadKey } from "@/utils/widgetContract";

export type WidgetKind = DataWidgetPayloadKey;

export type WidgetSettings = {
  qualifyingTotals: {
    event: string;
    gender: "Men" | "Women";
    ageGroup: string;
  };
  standards: {
    gender: "men" | "women";
    ageGroup: string;
  };
  intlRankings: {
    meet: string;
    ageCategory: string;
    gender: "Men" | "Women" | "";
  };
};

type WidgetRow = {
  leading: string;
  title: string;
  trailing: string;
  subtitle?: string;
};

export type DataWidgetPayload = {
  title: string;
  subtitle: string;
  emptyMessage: string;
  linkURL: string;
  maxRows: number;
  rows: WidgetRow[];
};

export const WIDGET_SETTINGS_STORAGE_KEY = "meetcal.widgetSettings";

export const QUALIFYING_TOTALS_WIDGET_MAX_ROWS = 10;
export const STANDARDS_WIDGET_MAX_ROWS = 10;
export const INTL_RANKINGS_WIDGET_MAX_ROWS = 7;

export const WIDGET_PAYLOAD_ROW_LIMIT = 20;

export const defaultWidgetSettings: WidgetSettings = {
  qualifyingTotals: {
    event: "Nationals",
    gender: "Men",
    ageGroup: "Senior",
  },
  standards: {
    gender: "men",
    ageGroup: "senior",
  },
  intlRankings: {
    meet: "",
    ageCategory: "Senior",
    gender: "Men",
  },
};

export async function loadWidgetSettings(): Promise<WidgetSettings> {
  const stored = await AsyncStorage.getItem(WIDGET_SETTINGS_STORAGE_KEY);
  if (!stored) return defaultWidgetSettings;

  try {
    const parsed: unknown = JSON.parse(stored);
    return mergeWidgetSettings(parsed);
  } catch {
    return defaultWidgetSettings;
  }
}

export async function saveWidgetSettings(settings: WidgetSettings) {
  await AsyncStorage.setItem(
    WIDGET_SETTINGS_STORAGE_KEY,
    JSON.stringify(settings),
  );
}

function readSection(value: unknown, key: string): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const section = value[key];
  if (!isRecord(section)) {
    return {};
  }
  return section;
}

function readString(section: Record<string, unknown>, key: string, fallback: string): string {
  const value = section[key];
  return typeof value === "string" ? value : fallback;
}

function readEnum<T extends string>(
  section: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = section[key];
  return allowed.find((option) => option === value) ?? fallback;
}

export function mergeWidgetSettings(value: unknown): WidgetSettings {
  const qualifyingTotals = readSection(value, "qualifyingTotals");
  const standards = readSection(value, "standards");
  const intlRankings = readSection(value, "intlRankings");

  return {
    qualifyingTotals: {
      event: readString(
        qualifyingTotals,
        "event",
        defaultWidgetSettings.qualifyingTotals.event,
      ),
      gender: readEnum(
        qualifyingTotals,
        "gender",
        ["Men", "Women"] as const,
        defaultWidgetSettings.qualifyingTotals.gender,
      ),
      ageGroup: readString(
        qualifyingTotals,
        "ageGroup",
        defaultWidgetSettings.qualifyingTotals.ageGroup,
      ),
    },
    standards: {
      gender: readEnum(
        standards,
        "gender",
        ["men", "women"] as const,
        defaultWidgetSettings.standards.gender,
      ),
      ageGroup: readString(
        standards,
        "ageGroup",
        defaultWidgetSettings.standards.ageGroup,
      ),
    },
    intlRankings: {
      meet: readString(
        intlRankings,
        "meet",
        defaultWidgetSettings.intlRankings.meet,
      ),
      ageCategory: readString(
        intlRankings,
        "ageCategory",
        defaultWidgetSettings.intlRankings.ageCategory,
      ),
      gender: readEnum(
        intlRankings,
        "gender",
        ["Men", "Women", ""] as const,
        defaultWidgetSettings.intlRankings.gender,
      ),
    },
  };
}

export function readWidgetFilters<K extends WidgetKind>(
  kind: K,
  filters: Record<string, string>,
): WidgetSettings[K] {
  return mergeWidgetSettings({ [kind]: filters })[kind];
}

export function applyWidgetFilters(
  settings: WidgetSettings,
  kind: WidgetKind,
  filters: Record<string, string>,
): WidgetSettings {
  switch (kind) {
    case "qualifyingTotals":
      return { ...settings, qualifyingTotals: readWidgetFilters(kind, filters) };
    case "standards":
      return { ...settings, standards: readWidgetFilters(kind, filters) };
    case "intlRankings":
      return { ...settings, intlRankings: readWidgetFilters(kind, filters) };
  }
}

export function buildQualifyingTotalsWidgetPayload(
  totalsData: QualifyingTotalsData,
  settings: WidgetSettings["qualifyingTotals"],
): DataWidgetPayload {
  return {
    title: "Qualifying Totals",
    subtitle: filterSummary(
      [settings.event, settings.gender, formatAgeGroupLabel(settings.ageGroup)],
      "",
    ),
    emptyMessage: "No qualifying totals",
    linkURL: createQualifyingTotalsDeepLink(settings),
    maxRows: QUALIFYING_TOTALS_WIDGET_MAX_ROWS,
    rows: selectQualifyingTotals(totalsData, settings)
      .slice(0, WIDGET_PAYLOAD_ROW_LIMIT)
      .map(({ bodyweightDivision, qt }) => ({
        leading: bodyweightDivision,
        title: "",
        trailing: `${qt}kg`,
      })),
  };
}

export function buildStandardsWidgetPayload(
  standardsData: StandardsData,
  settings: WidgetSettings["standards"],
): DataWidgetPayload {
  const standards = selectStandards(standardsData, settings);

  return {
    title: "A/B Standards",
    subtitle: filterSummary(
      [formatGender(settings.gender), formatAgeGroupLabel(settings.ageGroup)],
      "",
    ),
    emptyMessage: "No standards",
    linkURL: createStandardsDeepLink(settings),
    maxRows: STANDARDS_WIDGET_MAX_ROWS,
    rows: standards.slice(0, WIDGET_PAYLOAD_ROW_LIMIT).map((standard) => ({
      leading: standard.weightClass,
      title: formatReferenceKg(standard.a),
      trailing: formatReferenceKg(standard.b),
    })),
  };
}

export function buildIntlRankingsWidgetPayload(
  rankings: IntlRanking[],
  settings: WidgetSettings["intlRankings"],
): DataWidgetPayload {
  const rows = filterIntlRankings(rankings, settings)
    .slice(0, WIDGET_PAYLOAD_ROW_LIMIT)
    .map((ranking) => ({
      leading: `#${ranking.ranking}`,
      title: ranking.name,
      subtitle: `${ranking.weightClass} • ${ranking.total}kg`,
      trailing: `${ranking.percentA}%`,
    }));

  return {
    title: "International Rankings",
    subtitle: filterSummary(
      [settings.meet, settings.ageCategory, settings.gender],
      "",
    ),
    emptyMessage: "No rankings",
    linkURL: createIntlRankingsDeepLink(settings),
    maxRows: INTL_RANKINGS_WIDGET_MAX_ROWS,
    rows,
  };
}

export type DataWidgetPayloads = Record<DataWidgetPayloadKey, DataWidgetPayload>;

export type ClearedDataWidgetPayloads = Record<DataWidgetPayloadKey, null>;

export function buildClearedDataWidgetPayloads(): ClearedDataWidgetPayloads {
  return { qualifyingTotals: null, standards: null, intlRankings: null };
}

export type DataWidgetSourceData = {
  totalsData: QualifyingTotalsData;
  standardsData: StandardsData;
  intlRankings: IntlRanking[];
};

export function buildDataWidgetPayloads(
  data: DataWidgetSourceData,
  settings: WidgetSettings,
): DataWidgetPayloads {
  return {
    qualifyingTotals: buildQualifyingTotalsWidgetPayload(
      data.totalsData,
      settings.qualifyingTotals,
    ),
    standards: buildStandardsWidgetPayload(data.standardsData, settings.standards),
    intlRankings: buildIntlRankingsWidgetPayload(
      data.intlRankings,
      settings.intlRankings,
    ),
  };
}

export const LOCKED_DATA_WIDGET_SUBTITLE = "Subscription required";

function lockedPayload(
  title: string,
  noun: string,
  path: string,
  maxRows: number,
): DataWidgetPayload {
  return {
    title,
    subtitle: LOCKED_DATA_WIDGET_SUBTITLE,
    emptyMessage: `Subscribe in MeetCal to see ${noun}.`,
    linkURL: createAppDeepLink(path),
    maxRows,
    rows: [],
  };
}

export function buildLockedDataWidgetPayloads(): DataWidgetPayloads {
  return {
    qualifyingTotals: lockedPayload(
      "Qualifying Totals",
      "qualifying totals",
      DEEP_LINKS.qualifyingTotals,
      QUALIFYING_TOTALS_WIDGET_MAX_ROWS,
    ),
    standards: lockedPayload(
      "A/B Standards",
      "A/B standards",
      DEEP_LINKS.standards,
      STANDARDS_WIDGET_MAX_ROWS,
    ),
    intlRankings: lockedPayload(
      "International Rankings",
      "international rankings",
      DEEP_LINKS.intlRankings,
      INTL_RANKINGS_WIDGET_MAX_ROWS,
    ),
  };
}

let dataWidgetWriteCount = 0;

export function getDataWidgetWriteCount(): number {
  return dataWidgetWriteCount;
}

export function markDataWidgetCommitStarted(): void {
  dataWidgetWriteCount += 1;
}

export function isDataWidgetModuleAvailable(): boolean {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return false;
  return typeof NativeModules.SavedWidget?.updateDataWidgets === "function";
}

export function syncDataWidgets(payloads: DataWidgetPayloads | ClearedDataWidgetPayloads) {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;

  const module = NativeModules.SavedWidget;
  if (!module?.updateDataWidgets) {
    devLog("[Widget] Data widget module method not available");
    return;
  }

  dataWidgetWriteCount += 1;
  module.updateDataWidgets(JSON.stringify(payloads));
}

export function syncPremiumEntitlementHint(isSubscribed: boolean | null): void {
  if (isSubscribed === null) return;
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;

  const module = NativeModules.SavedWidget;
  if (typeof module?.updateEntitlementHint !== "function") {
    devLog("[Widget] Entitlement hint method not available");
    return;
  }

  try {
    module.updateEntitlementHint(isSubscribed);
  } catch (error) {
    console.warn("[Widget] Entitlement hint update failed", error);
  }
}

function formatGender(gender: string) {
  return gender === "men" ? "Men" : "Women";
}

export function areWidgetSettingsEqual(
  left: WidgetSettings,
  right: WidgetSettings,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function normalizeWidgetSettings(
  settings: WidgetSettings,
  totalsData: QualifyingTotalsData,
  intlRankings: IntlRanking[],
): WidgetSettings {
  const categories = categoriesFromTotals(totalsData);
  const event = pickOption(
    settings.qualifyingTotals.event,
    categories.events,
    defaultQualifyingEvent(categories.events),
  );
  const ageGroup = pickOption(settings.qualifyingTotals.ageGroup, qualifyingAgeGroups(categories, event));

  const meet = pickOption(
    settings.intlRankings.meet,
    rankingMeets(intlRankings),
    computeDefaultRankingFilters(intlRankings).meet,
  );
  const ageCategory = pickOption(
    settings.intlRankings.ageCategory,
    rankingAgeCategories(intlRankings, meet),
    "Senior",
  );
  const gender = pickOption(settings.intlRankings.gender, rankingGenders(intlRankings), "Men");

  const normalized: WidgetSettings = {
    qualifyingTotals: { ...settings.qualifyingTotals, event, ageGroup },
    standards: settings.standards,
    intlRankings: { meet, ageCategory, gender },
  };

  return areWidgetSettingsEqual(settings, normalized) ? settings : normalized;
}

export function hasResolvedWidgetFilters(
  settings: WidgetSettings,
  totalsData: QualifyingTotalsData,
  standardsData: StandardsData,
  intlRankings: IntlRanking[],
): boolean {
  const categories = categoriesFromTotals(totalsData);
  if (
    categories.events.length === 0 ||
    Object.keys(standardsData).length === 0 ||
    intlRankings.length === 0
  ) {
    return false;
  }

  const { event, ageGroup } = settings.qualifyingTotals;
  return (
    categories.events.includes(event) &&
    qualifyingAgeGroups(categories, event).includes(ageGroup) &&
    rankingMeets(intlRankings).includes(settings.intlRankings.meet)
  );
}

export function canSyncDataWidgets(state: {
  loading: boolean;
  error: unknown;
  settings: WidgetSettings;
  totalsData: QualifyingTotalsData;
  standardsData: StandardsData;
  intlRankings: IntlRanking[];
}): boolean {
  if (state.loading || state.error) return false;
  return hasResolvedWidgetFilters(
    state.settings,
    state.totalsData,
    state.standardsData,
    state.intlRankings,
  );
}
