export type AtlasAppSurface =
  | "app_meet_page"
  | "app_start_list"
  | "app_session_details"
  | "app_meet_info"
  | "app_coach_view";

type AtlasHookKind = "coach" | "programs";

type AtlasHookTarget = {
  path: string;
  fixedParams: readonly (readonly [string, string])[];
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

const ATLAS_ORIGIN = "https://atlas.meetcal.app";
const UTM_SOURCE = "meetcal";

const ATLAS_HOOKS: Record<AtlasHookKind, AtlasHookTarget> = {
  coach: {
    path: "/start",
    fixedParams: [["plan", "free"]],
    campaign: "atlas_coach_free",
    lead: "Coaching athletes at this meet? Program their peak in Atlas.",
    action: "Start free",
  },
  programs: {
    path: "/programs",
    fixedParams: [],
    campaign: "atlas_program_directory",
    lead: "Preparing for this meet?",
    action: "Find meet prep programs in the Atlas program directory",
  },
};

const HOOK_BY_SURFACE: Record<AtlasAppSurface, AtlasHookKind> = {
  app_meet_page: "programs",
  app_start_list: "programs",
  app_session_details: "programs",
  app_meet_info: "programs",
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
    ...hook.fixedParams,
    ["utm_source", UTM_SOURCE],
    ["utm_medium", surface],
    ["utm_campaign", hook.campaign],
  ];
  if (slug) params.push(["utm_content", slug]);
  const query = params
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");
  const url = `${ATLAS_ORIGIN}${hook.path}?${query}`;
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
