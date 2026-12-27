import { logged } from "@/lib/device-storage";
import { attempting } from "@/lib/effects";
import { isRecord } from "@/lib/is-record";
import * as Effect from "effect/Effect";
import type { Href } from "expo-router";
import { Linking } from "react-native";

const APP_SCHEME = "meetcal";

export const DEEP_LINKS = {
  saved: "/open/saved",
  widgetSettings: "/schedule-toolbar/widget-settings",
  qualifyingTotals: "/comp-data/new-qualifying-totals",
  standards: "/comp-data/new-standards",
  intlRankings: "/comp-data/rankings",
} as const;

type SessionDetailsParams = {
  id?: string;
  meet?: string;
  sessionNumber?: string | number;
  platform?: string;
  weightClass?: string;
  startTime?: string;
  weighInTime?: string;
  date?: string;
  athleteName?: string;
};

type NotificationData = Record<string, unknown> | null | undefined;

export function createAppDeepLink(path: string, params?: Record<string, unknown>) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const query = new URLSearchParams();

  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      query.set(key, String(value));
    }
  });

  const queryString = query.toString();
  return `${APP_SCHEME}://${normalizedPath}${queryString ? `?${queryString}` : ""}`;
}

export function createSessionDetailsDeepLink(params: SessionDetailsParams) {
  return createAppDeepLink("/shared-screens/schedule-details", params);
}

export function createQualifyingTotalsDeepLink(params: {
  event: string;
  gender: string;
  ageGroup: string;
}) {
  return createAppDeepLink(DEEP_LINKS.qualifyingTotals, params);
}

export function createStandardsDeepLink(params: {
  gender: string;
  ageGroup: string;
}) {
  return createAppDeepLink(DEEP_LINKS.standards, params);
}

export function createIntlRankingsDeepLink(params: {
  meet: string;
  ageCategory: string;
  gender: string;
}) {
  return createAppDeepLink(DEEP_LINKS.intlRankings, {
    meet: params.meet,
    age_category: params.ageCategory,
    gender: params.gender,
  });
}

export function getNotificationDeepLink(data: NotificationData) {
  if (!data) return null;

  const value =
    data.url ??
    data.deepLink ??
    data.deeplink ??
    data.link ??
    data.route;

  return typeof value === "string" && value.trim() ? value : null;
}

export function getOneSignalDeepLink(event: unknown) {
  const payload = isRecord(event) ? event : {};
  const result = isRecord(payload.result) ? payload.result : {};
  const notification = isRecord(payload.notification) ? payload.notification : {};

  const values = [
    result.url,
    getNotificationDeepLink(isRecord(notification.additionalData) ? notification.additionalData : null),
    notification.launchURL,
  ];

  const value = values.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.trim().length > 0,
  );

  return value ?? null;
}

export function isInternalRoutePath(value: unknown): value is Href & string {
  if (typeof value !== 'string') return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (value.includes('\\')) return false;
  const first = value.charCodeAt(1);
  return !(first <= 0x20 || first === 0x7f);
}

export function normalizeDeepLinkHref(value: string): Href | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/")) {
    return isInternalRoutePath(trimmed) ? trimmed : null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== `${APP_SCHEME}:`) {
      return null;
    }

    const hostPath =
      parsed.hostname && parsed.hostname !== APP_SCHEME
        ? `/${parsed.hostname}`
        : "";
    const path = `${hostPath}${parsed.pathname || ""}` || "/";
    const href = `${path}${parsed.search}`;
    return isInternalRoutePath(href) ? href : null;
  } catch {
    return null;
  }
}

export function sessionDetailsReturnPath(session: {
  meet: string;
  sessionNumber: number;
  platform: string;
}): string {
  const href = normalizeDeepLinkHref(createSessionDetailsDeepLink(session));
  return typeof href === "string" ? href : "/shared-screens/schedule-details";
}

export function deepLinkOpensPath(url: string, pathname: string): boolean {
  const href = normalizeDeepLinkHref(url);
  if (typeof href !== "string") return false;
  const [hrefPath = ""] = href.split(/[?#]/, 1);
  const path = hrefPath.replace(/\/+$/, "") || "/";
  return path === (pathname.replace(/\/+$/, "") || "/");
}

export const externalLinkOpened = (value: string) =>
  attempting(() => Linking.canOpenURL(value)).pipe(
    Effect.flatMap((supported) => (supported ? attempting(() => Linking.openURL(value)) : Effect.void)),
    Effect.asVoid,
    Effect.catch(logged("[DeepLinks] Failed to open external link:", "warn")),
  );
