import { isRecord } from "@/lib/is-record";
import { filterSummary } from "@/lib/filter-summary";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { NativeModules, Platform } from "react-native";

import type { FilterSection } from "@/types/filters";
import { defaultQualifyingEvent, sortQualifyingEvents } from "@/lib/comp-data-filters";
import { QualifyingTotalsData } from "@/lib/database/fetch-qualifying-totals";
import { IntlRanking } from "@/lib/database/fetchIntlRankings";
import { computeDefaultRankingFilters } from "@/lib/rankings-filters";
import { sortAgeGroups } from "@/lib/sortAgeGroups";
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
  const totals =
    totalsData[settings.event]?.[settings.ageGroup]?.[settings.gender] ?? {};

  return {
    title: "Qualifying Totals",
    subtitle: filterSummary(
      [settings.event, settings.gender, formatAgeGroup(settings.ageGroup)],
      "",
    ),
    emptyMessage: "No qualifying totals",
    linkURL: createQualifyingTotalsDeepLink(settings),
    maxRows: QUALIFYING_TOTALS_WIDGET_MAX_ROWS,
    rows: Object.entries(totals)
      .slice(0, WIDGET_PAYLOAD_ROW_LIMIT)
      .map(([weightClass, total]) => ({
        leading: weightClass,
        title: "",
        trailing: `${total}kg`,
      })),
  };
}

export function buildStandardsWidgetPayload(
  standardsData: StandardsData,
  settings: WidgetSettings["standards"],
): DataWidgetPayload {
  const standards = standardsData[settings.ageGroup]?.[settings.gender] ?? [];

  return {
    title: "A/B Standards",
    subtitle: filterSummary(
      [formatGender(settings.gender), formatAgeGroup(settings.ageGroup)],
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
  const rows = rankings
    .filter(
      (ranking) =>
        (!settings.meet || ranking.meet === settings.meet) &&
        (!settings.ageCategory || ranking.ageCategory === settings.ageCategory) &&
        (!settings.gender || ranking.gender === settings.gender),
    )
    .sort((a, b) => a.ranking - b.ranking)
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

export function formatAgeGroup(ageGroup: string) {
  if (!ageGroup) return "";
  const upper = ageGroup.toUpperCase();
  if (upper.startsWith("U")) return upper;
  return ageGroup.charAt(0).toUpperCase() + ageGroup.slice(1);
}

function formatGender(gender: string) {
  return gender === "men" ? "Men" : "Women";
}

const OPTION_COLLATOR_OPTIONS: Intl.CollatorOptions = { sensitivity: "base" };

function compareOptionLabels(left: string, right: string): number {
  return left.localeCompare(right, undefined, OPTION_COLLATOR_OPTIONS);
}

function sortedUnique<T extends string>(values: readonly (T | undefined | null)[]): T[] {
  return Array.from(new Set(values))
    .filter((value): value is T => Boolean(value))
    .sort(compareOptionLabels);
}

export type WidgetFilterOptions = {
  events: string[];
  rankingMeets: string[];
  rankingGenders: IntlRanking["gender"][];
};

export function buildWidgetFilterOptions(
  totalsData: QualifyingTotalsData,
  intlRankings: IntlRanking[],
): WidgetFilterOptions {
  return {
    events: sortQualifyingEvents(sortedUnique(Object.keys(totalsData))),
    rankingMeets: sortedUnique(intlRankings.map((ranking) => ranking.meet)),
    rankingGenders: sortedUnique(intlRankings.map((ranking) => ranking.gender)),
  };
}

export function buildTotalsAgeGroupOptions(
  totalsData: QualifyingTotalsData,
  event: string,
): string[] {
  if (!event) return [];
  return sortAgeGroups(Object.keys(totalsData[event] ?? {}), {
    includeExtended: true,
  });
}

export function buildRankingAgeCategoryOptions(
  intlRankings: IntlRanking[],
  meet: string,
): string[] {
  const ageCategories = intlRankings
    .filter((ranking) => !meet || ranking.meet === meet)
    .map((ranking) => ranking.ageCategory)
    .filter(Boolean);
  return sortAgeGroups(Array.from(new Set(ageCategories)), {
    includeExtended: true,
  });
}

export function areWidgetSettingsEqual(
  left: WidgetSettings,
  right: WidgetSettings,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function pickOption<T extends string>(
  current: T,
  options: readonly T[],
  preferred?: T,
): T {
  if (options.includes(current)) return current;
  if (preferred && options.includes(preferred)) return preferred;
  return options[0] ?? current;
}

export function normalizeWidgetSettings(
  settings: WidgetSettings,
  totalsData: QualifyingTotalsData,
  intlRankings: IntlRanking[],
): WidgetSettings {
  const { events, rankingMeets, rankingGenders } = buildWidgetFilterOptions(
    totalsData,
    intlRankings,
  );

  const event = pickOption(
    settings.qualifyingTotals.event,
    events,
    defaultQualifyingEvent(events),
  );
  const ageGroup = pickOption(
    settings.qualifyingTotals.ageGroup,
    buildTotalsAgeGroupOptions(totalsData, event),
  );

  const meet = pickOption(
    settings.intlRankings.meet,
    rankingMeets,
    computeDefaultRankingFilters(intlRankings).meet,
  );
  const ageCategory = pickOption(
    settings.intlRankings.ageCategory,
    buildRankingAgeCategoryOptions(intlRankings, meet),
    "Senior",
  );
  const gender = pickOption(
    settings.intlRankings.gender,
    rankingGenders,
    "Men",
  );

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
  const { events, rankingMeets } = buildWidgetFilterOptions(
    totalsData,
    intlRankings,
  );
  if (
    events.length === 0 ||
    Object.keys(standardsData).length === 0 ||
    intlRankings.length === 0
  ) {
    return false;
  }

  return (
    events.includes(settings.qualifyingTotals.event) &&
    buildTotalsAgeGroupOptions(
      totalsData,
      settings.qualifyingTotals.event,
    ).includes(settings.qualifyingTotals.ageGroup) &&
    rankingMeets.includes(settings.intlRankings.meet)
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

function toFilterOptions(values: string[], label?: (value: string) => string) {
  return values.map((value) => ({
    value,
    label: label ? label(value) : value,
  }));
}

export function buildQualifyingTotalsFilterSections(
  totalsData: QualifyingTotalsData,
  selectedEvent: string,
): FilterSection[] {
  return [
    {
      id: "event",
      title: "Event",
      options: toFilterOptions(buildWidgetFilterOptions(totalsData, []).events),
    },
    {
      id: "gender",
      title: "Gender",
      options: [
        { value: "Men", label: "Men" },
        { value: "Women", label: "Women" },
      ],
    },
    {
      id: "ageGroup",
      title: "Age Group",
      options: toFilterOptions(
        buildTotalsAgeGroupOptions(totalsData, selectedEvent),
        formatAgeGroup,
      ),
      dependsOn: ["event"],
    },
  ];
}

export function buildIntlRankingsFilterSections(
  intlRankings: IntlRanking[],
  selectedMeet: string,
): FilterSection[] {
  const { rankingMeets, rankingGenders } = buildWidgetFilterOptions(
    {},
    intlRankings,
  );

  return [
    {
      id: "meet",
      title: "Meet",
      options: toFilterOptions(rankingMeets),
    },
    {
      id: "ageCategory",
      title: "Age Category",
      options: toFilterOptions(
        buildRankingAgeCategoryOptions(intlRankings, selectedMeet),
      ),
      dependsOn: ["meet"],
    },
    {
      id: "gender",
      title: "Gender",
      options: toFilterOptions(rankingGenders),
    },
  ];
}

export const STANDARDS_FILTER_SECTIONS: FilterSection[] = [
  {
    id: "gender",
    title: "Gender",
    options: [
      { value: "men", label: "Men" },
      { value: "women", label: "Women" },
    ],
  },
  {
    id: "ageGroup",
    title: "Age Group",
    options: [
      { value: "u15", label: "U15" },
      { value: "youth", label: "Youth" },
      { value: "junior", label: "Junior" },
      { value: "senior", label: "Senior" },
    ],
  },
];
