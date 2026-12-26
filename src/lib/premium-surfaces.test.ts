import fs from "fs";
import path from "path";

import { SUBSCRIPTION_UNCHECKED_MESSAGE } from "@/lib/subscription-unchecked";
import { readFromProject } from "@/test-support/project-files";

const ROOT = path.join(__dirname, "..", "..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

const PREMIUM_SCREENS = [
  "src/app/comp-data/new-qualifying-totals.tsx",
  "src/app/comp-data/new-standards.tsx",
  "src/app/comp-data/rankings.tsx",
  "src/app/comp-data/records.tsx",
  "src/app/schedule-toolbar/widget-settings.tsx",
];

const COMP_DATA_INTENTS: Readonly<Record<string, { set: string; live: string }>> = {
  GetQualifyingTotalsIntent: { set: "qualifyingTotals", live: "liveQualifyingTotalsResult" },
  GetStandardsIntent: { set: "standards", live: "liveStandardsResult" },
  GetRankingsIntent: { set: "rankings", live: "liveRankingsResult" },
  GetRecordsIntent: { set: "records", live: "liveRecordsResult" },
};

const LIVE_ANSWERS = Object.values(COMP_DATA_INTENTS).map(({ live }) => live);

const SAVED_PAYLOADS = ["qualifyingTotalsPayload()", "standardsPayload()", "intlRankingsPayload()"];

const PREMIUM_READS = [...LIVE_ANSWERS, ...SAVED_PAYLOADS, "savedCompDataAnswer(", "MeetCalAPI.shared.athlete("];

const GATE = "guard PremiumGate.isUnlocked else";

const PREMIUM_ENDPOINTS = [
  "MeetCalAPI.shared.qualifyingTotals()",
  "MeetCalAPI.shared.standards()",
  "MeetCalAPI.shared.records()",
  "MeetCalAPI.shared.intlRankings()",
];

function topLevelDeclarations(source: string): Map<string, string> {
  const declarations = new Map<string, string>();
  const chunks = source.split(/^(?=(?:private |fileprivate )?(?:struct|enum|func|actor|class) )/m);
  for (const chunk of chunks) {
    const name = /^(?:private |fileprivate )?(?:struct|enum|func|actor|class) (\w+)/.exec(chunk)?.[1];
    if (name) declarations.set(name, chunk);
  }
  return declarations;
}

describe("premium surfaces", () => {
  it.each(PREMIUM_SCREENS)("%s renders behind SubscriptionGate", (file) => {
    expect(read(file)).toMatch(/<SubscriptionGate\b/);
  });

  const intents = read("plugins/ios-app-intents/Intents.swift");
  const declarations = topLevelDeclarations(intents);
  const intentBodies = Array.from(declarations.entries()).filter(([, body]) =>
    /^struct \w+: AppIntent\b/.test(body),
  );

  it("finds the intents (the parser still matches Intents.swift)", () => {
    const names = intentBodies.map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "GetAthleteResultsIntent",
        "GetQualifyingTotalsIntent",
        "GetStandardsIntent",
        "GetRankingsIntent",
        "GetRecordsIntent",
        "FindMeetsIntent",
      ]),
    );
  });

  it("every Siri intent that reads premium data checks the entitlement first", () => {
    const premiumIntents = intentBodies.filter(([, body]) => PREMIUM_READS.some((read) => body.includes(read)));
    expect(premiumIntents.map(([name]) => name).sort()).toEqual(
      ["GetAthleteResultsIntent", ...Object.keys(COMP_DATA_INTENTS)].sort(),
    );
    for (const [name, { set, live }] of Object.entries(COMP_DATA_INTENTS)) {
      const reads = (declarations.get(name) ?? "").split("\n").filter((line) => PREMIUM_READS.some((read) => line.includes(read)));
      expect(reads).toEqual([expect.stringMatching(new RegExp(`await gatedCompDataAnswer\\(\\.${set}, filters: filters, live: ${live}\\)$`))]);
    }
    const athleteResults = declarations.get("GetAthleteResultsIntent") ?? "";
    expect(athleteResults).toContain(GATE);
    expect(athleteResults.indexOf(GATE)).toBeLessThan(athleteResults.indexOf("MeetCalAPI.shared.athlete("));
  });

  it("the shared competition data answer checks the entitlement before it reads", () => {
    const gated = declarations.get("gatedCompDataAnswer") ?? "";
    const reads = [gated.indexOf("savedCompDataAnswer("), gated.indexOf("live(filters)")];
    expect(gated).toContain(GATE);
    for (const read of reads) expect(read).toBeGreaterThan(gated.indexOf(GATE));
    expect(intents.split("savedCompDataAnswer(")).toHaveLength(3);
    expect(intents.split(".savedPayload")).toHaveLength(2);
  });

  it("every Siri intent that reads premium data answers a failure from its reason, not always as a lost connection", () => {
    expect(declarations.get("gatedCompDataAnswer")).toContain("PremiumGate.failedAnswer(error, for: .compData(set))");
    for (const [name, body] of intentBodies.filter(([, text]) => text.includes("PremiumGate.isUnlocked"))) {
      expect({
        name,
        blamesTheConnection: body.includes("IntentFailure."),
        usesTheReason: /PremiumGate\.failedAnswer\(error/.test(body),
      }).toEqual({ name, blamesTheConnection: false, usesTheReason: true });
    }
  });

  it("the app, Siri and the website say the same when the subscription could not be checked", () => {
    expect(intents).toContain(`"${SUBSCRIPTION_UNCHECKED_MESSAGE}"`);
    expect(readFromProject("web", "src/utils/api/pass.rs")).toContain(`"${SUBSCRIPTION_UNCHECKED_MESSAGE.replace(/\.$/, "")}"`);
  });

  it("the premium tables are only fetched by the gated lookups", () => {
    const helpers = new Set(LIVE_ANSWERS);
    for (const [name, body] of declarations) {
      if (helpers.has(name)) continue;
      for (const endpoint of PREMIUM_ENDPOINTS) {
        expect({ name, fetches: body.includes(endpoint) }).toEqual({ name, fetches: false });
      }
    }
    for (const file of ["Queries.swift", "SemanticIndex.swift", "Entities.swift"]) {
      const source = read(`plugins/ios-app-intents/${file}`);
      for (const endpoint of [...PREMIUM_ENDPOINTS, ...PREMIUM_READS]) {
        expect({ file, endpoint, found: source.includes(endpoint) }).toEqual({
          file,
          endpoint,
          found: false,
        });
      }
    }
  });

  it("the locked Siri answer fails closed on a missing hint", () => {
    expect(read("targets/SavedWidget/MeetCalSharedModels.swift")).toContain(
      "defaults.bool(forKey: Key.entitlementHint)",
    );
  });
});
