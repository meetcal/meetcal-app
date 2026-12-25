export type AtlasAppSurface =
  | "app_meet_page"
  | "app_start_list"
  | "app_session_details"
  | "app_meet_info"
  | "app_coach_view";

type AtlasHookKind = "coach" | "meet";

type AtlasHookTarget = {
  campaign: string;
  lead: string;
  action: string;
};

export type AtlasHookLink = {
  url: string;
  lead: string;
  action: string;
  analytics: {
    url: string;
    utm_medium: AtlasAppSurface;
    utm_campaign: string;
    utm_content: string | null;
  };
};

const ATLAS_FREE_PLAN_URL = "https://atlas.meetcal.app/start";
const UTM_SOURCE = "meetcal";

const ATLAS_HOOKS: Record<AtlasHookKind, AtlasHookTarget> = {
  coach: {
    campaign: "atlas_coach_free",
    lead: "Coaching athletes at this meet? Program their peak in Atlas.",
    action: "Start Free",
  },
  meet: {
    campaign: "atlas_meet_coach_free",
    lead: "Coaching athletes for this meet? Plan their meet prep in Atlas.",
    action: "Start Free",
  },
};

const HOOK_BY_SURFACE: Record<AtlasAppSurface, AtlasHookKind> = {
  app_meet_page: "meet",
  app_start_list: "meet",
  app_session_details: "meet",
  app_meet_info: "meet",
  app_coach_view: "coach",
};

const NOT_A_LETTER_OR_NUMBER = /[^\p{Alphabetic}\p{N}]+/u;

export function meetSlug(meetName: string): string {
  return meetName
    .toLowerCase()
    .split(NOT_A_LETTER_OR_NUMBER)
    .filter((word) => word.length > 0)
    .join("-");
}

export function atlasHookLink(surface: AtlasAppSurface, meetName: string): AtlasHookLink {
  const hook = ATLAS_HOOKS[HOOK_BY_SURFACE[surface]];
  const slug = meetSlug(meetName);
  const params: (readonly [string, string])[] = [
    ["plan", "free"],
    ["utm_source", UTM_SOURCE],
    ["utm_medium", surface],
    ["utm_campaign", hook.campaign],
  ];
  if (slug) params.push(["utm_content", slug]);
  const query = params
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");
  const url = `${ATLAS_FREE_PLAN_URL}?${query}`;
  return {
    url,
    lead: hook.lead,
    action: hook.action,
    analytics: {
      url,
      utm_medium: surface,
      utm_campaign: hook.campaign,
      utm_content: slug || null,
    },
  };
}
