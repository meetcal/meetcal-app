import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atlasHookLink, meetSlug, type AtlasAppSurface } from "@/lib/atlas-links";

type HookCopy = { lead: string; action: string };
type SlugCase = { name: string; slug: string };
type LinkCase = { hook: string; medium: string; meet: string | null; url: string };
type AtlasLinksFixture = {
  copy: Record<string, HookCopy>;
  slugs: SlugCase[];
  links: LinkCase[];
};

const APP_SURFACES: readonly AtlasAppSurface[] = [
  "app_meet_page",
  "app_start_list",
  "app_session_details",
  "app_meet_info",
  "app_coach_view",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHookCopy(value: unknown): value is HookCopy {
  return isRecord(value) && typeof value.lead === "string" && typeof value.action === "string";
}

function isSlugCase(value: unknown): value is SlugCase {
  return isRecord(value) && typeof value.name === "string" && typeof value.slug === "string";
}

function isLinkCase(value: unknown): value is LinkCase {
  return (
    isRecord(value) &&
    typeof value.hook === "string" &&
    typeof value.medium === "string" &&
    (value.meet === null || typeof value.meet === "string") &&
    typeof value.url === "string"
  );
}

function readFixture(): AtlasLinksFixture {
  const parsed: unknown = JSON.parse(
    readFileSync(join(__dirname, "..", "..", "fixtures", "atlas-links.json"), "utf8"),
  );
  if (
    !isRecord(parsed) ||
    !isRecord(parsed.copy) ||
    !Object.values(parsed.copy).every(isHookCopy) ||
    !Array.isArray(parsed.slugs) ||
    !parsed.slugs.every(isSlugCase) ||
    !Array.isArray(parsed.links) ||
    !parsed.links.every(isLinkCase)
  ) {
    throw new Error("fixtures/atlas-links.json does not have the expected shape");
  }
  return {
    copy: Object.fromEntries(Object.entries(parsed.copy).filter((entry): entry is [string, HookCopy] => isHookCopy(entry[1]))),
    slugs: parsed.slugs.filter(isSlugCase),
    links: parsed.links.filter(isLinkCase),
  };
}

const fixture = readFixture();

const appCases = fixture.links.flatMap((linkCase) => {
  const surface = APP_SURFACES.find((candidate) => candidate === linkCase.medium);
  return surface && linkCase.meet !== null ? [{ ...linkCase, surface, meet: linkCase.meet }] : [];
});

describe("meetSlug", () => {
  it.each(fixture.slugs)("slugs $name the way the website does", ({ name, slug }) => {
    expect(meetSlug(name)).toBe(slug);
  });
});

describe("atlasHookLink", () => {
  it("has a shared case for every app surface", () => {
    expect(new Set(appCases.map(({ surface }) => surface))).toEqual(new Set(APP_SURFACES));
  });

  it.each(appCases)("tags the $medium link for $meet", ({ surface, meet, url, hook }) => {
    const link = atlasHookLink(surface, meet);

    expect(link.url).toBe(url);
    expect({ lead: link.lead, action: link.action }).toEqual(fixture.copy[hook]);
  });

  it("reports the same tags to analytics that the link carries", () => {
    const link = atlasHookLink("app_coach_view", "Meet Alpha");
    const params = new URL(link.url).searchParams;

    expect(link.analytics).toEqual({
      url: link.url,
      utm_medium: params.get("utm_medium"),
      utm_campaign: params.get("utm_campaign"),
      utm_content: params.get("utm_content"),
    });
    expect(params.get("plan")).toBe("free");
    expect(params.get("utm_source")).toBe("meetcal");
  });

  it("leaves out utm_content when the meet name has no letters or numbers", () => {
    expect(atlasHookLink("app_meet_page", " - ").analytics.utm_content).toBeNull();
  });

  it("never says lifters, warmups, trial or the Atlas Marketplace", () => {
    const copy = APP_SURFACES.map((surface) => {
      const { lead, action } = atlasHookLink(surface, "Meet Alpha");
      return `${lead} ${action}`;
    }).join(" ");

    expect(copy).not.toMatch(/lifter|warm-?up|trial|the atlas marketplace/i);
  });
});
