import fs from "fs";
import path from "path";

import * as fc from "fast-check";

import { defaultQualifyingEvent } from "@/lib/comp-data-filters";
import type { IntlRanking } from "@/lib/database/fetchIntlRankings";
import { computeDefaultRankingFilters } from "@/lib/rankings-filters";
import { sortAgeGroups } from "@/lib/sortAgeGroups";
import { itemAt } from "@/test-support/checked-access";

const INTENTS = path.join(__dirname, "..", "..", "plugins", "ios-app-intents");
const read = (file: string) => fs.readFileSync(path.join(INTENTS, file), "utf8");

function capture(source: string, pattern: RegExp): string {
  const match = pattern.exec(source);
  if (!match) throw new Error(`${pattern} not found`);
  return itemAt(match, 1);
}

const swiftDefaults = capture(read("Entities.swift"), /^enum CompDataDefaults \{\n([\s\S]*?)^\}/m);
const swiftString = (name: string) =>
  capture(swiftDefaults, new RegExp(`static let ${name} = #?"(.*)"#?$`, "m"));
const swiftList = (name: string) =>
  Array.from(
    capture(swiftDefaults, new RegExp(`static let ${name} = \\[([\\s\\S]*?)\\]$`, "m")).matchAll(/"([^"]*)"/g),
    (match) => itemAt(match, 1),
  );

const GENDER = swiftString("gender");
const AGE_CATEGORY = swiftString("ageCategory");
const SEASON = new RegExp(swiftString("seasonPattern"));
const EVENT_PATTERNS = swiftList("eventPatterns").map((pattern) => new RegExp(pattern));
const AGE_ORDER = swiftList("ageCategoryOrder");

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
const distinct = (values: string[]) => Array.from(new Set(values));

function siriEvent(events: readonly string[]): string | undefined {
  const season = (event: string) => Number(SEASON.exec(event)?.[0] ?? 0);
  const sorted = [...events].sort((a, b) => season(b) - season(a) || byName(a, b));
  const preferred = EVENT_PATTERNS.map((pattern) => sorted.find((event) => pattern.test(event)));
  return preferred.find((event) => event !== undefined) ?? sorted[0];
}

function siriAgeRank(category: string): number {
  const name = category.toLowerCase();
  const known = AGE_ORDER.indexOf(name);
  return known >= 0 ? known : AGE_ORDER.length + (name.startsWith("masters") ? 1 : 0);
}

function siriAgeOrder(a: string, b: string): number {
  const byRank = siriAgeRank(a) - siriAgeRank(b);
  const ages = [a, b].map((category) => Number(/[0-9]+/.exec(category)?.[0]));
  const bothHaveAges = siriAgeRank(a) > AGE_ORDER.length && ages.every(Number.isFinite);
  return byRank || (bothHaveAges ? itemAt(ages, 0) - itemAt(ages, 1) : byName(a, b));
}

const siriAgeCategory = (categories: string[]) =>
  categories.includes(AGE_CATEGORY) ? AGE_CATEGORY : [...categories].sort(siriAgeOrder)[0];
const siriGender = (genders: string[]) => (genders.includes(GENDER) ? GENDER : [...genders].sort(byName)[0]);

const eventArb = fc.oneof(
  fc
    .tuple(
      fc.constantFrom("", "2025 ", "2026 ", "2027 ", "2028 "),
      fc.constantFrom("Nationals", "Series", "Virus Finals", "National Championships"),
      fc.constantFrom("", " (Adaptive)", " (pre-Aug 1)"),
    )
    .map((parts) => parts.join("")),
  fc.constantFrom("IMWA Worlds", "Master's Pan Ams", "nationals", "12027 Nationals", "2027Nationals"),
);
const ageArb = fc.constantFrom(
  "U11", "U13", "U15", "U17", "Youth", "Junior", "University", "U23", "U25", "Senior", "Adaptive", "Open",
  "Masters", "Masters 35", "Masters 40", "Masters 100",
);
const rankingArb: fc.Arbitrary<IntlRanking> = fc.record({
  meet: fc.constantFrom("Worlds", "Pan Ams", "Youth Cup"),
  ageCategory: fc.constantFrom("U15", "U17", "Youth", "Junior", "University", "Senior"),
  gender: fc.constantFrom("Men", "Women"),
  ranking: fc.constant(1),
  name: fc.constant("Lifter"),
  weightClass: fc.constant("60kg"),
  total: fc.constant(200),
  percentA: fc.constant(90),
});

const SWIFT_STEPS = `    static func event(in events: [String]) -> String? {
        let sorted = newestFirst(events)
        for pattern in eventPatterns {
            if let preferred = sorted.first(where: { $0.range(of: pattern, options: .regularExpression) != nil }) {
                return preferred
            }
        }
        return sorted.first
    }

    static func newestFirst(_ events: [String]) -> [String] {
        events.sorted { lhs, rhs in
            let seasons = (season(of: lhs), season(of: rhs))
            return seasons.0 == seasons.1 ? precedes(lhs, rhs) : seasons.0 > seasons.1
        }
    }

    static func season(of event: String) -> Int {
        guard let prefix = event.range(of: seasonPattern, options: .regularExpression) else { return 0 }
        return Int(event[prefix].dropLast()) ?? 0
    }

    static func ageCategory(in categories: [String]) -> String? {
        categories.contains(ageCategory) ? ageCategory : categories.min(by: isYounger)
    }

    static func isYounger(_ lhs: String, _ rhs: String) -> Bool {
        let ranks = (ageRank(lhs), ageRank(rhs))
        if ranks.0 != ranks.1 { return ranks.0 < ranks.1 }
        guard let ages = mastersAges(lhs, rhs) else { return precedes(lhs, rhs) }
        return ages.0 < ages.1
    }

    static func ageRank(_ category: String) -> Int {
        let name = category.lowercased()
        if let known = ageCategoryOrder.firstIndex(of: name) { return known }
        return ageCategoryOrder.count + (name.hasPrefix("masters") ? 1 : 0)
    }

    static func mastersAges(_ lhs: String, _ rhs: String) -> (Int, Int)? {
        guard ageRank(lhs) > ageCategoryOrder.count, let lhsAge = firstNumber(in: lhs), let rhsAge = firstNumber(in: rhs)
        else { return nil }
        return (lhsAge, rhsAge)
    }

    private static func firstNumber(in text: String) -> Int? {
        text.range(of: "[0-9]+", options: .regularExpression).flatMap { Int(text[$0]) }
    }

    static func gender(in genders: [String]) -> String? {
        genders.contains(gender) ? gender : genders.min(by: precedes)
    }

    private static func precedes(_ lhs: String, _ rhs: String) -> Bool {
        lhs.compare(rhs, options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US"))
            == .orderedAscending
    }
`;

describe("the defaults Siri fills in (`CompDataDefaults` in plugins/ios-app-intents/Entities.swift)", () => {
  it("pick the app's default qualifying event", () => {
    fc.assert(
      fc.property(fc.uniqueArray(eventArb, { minLength: 1, maxLength: 12 }), (events) => {
        expect(siriEvent(events)).toBe(defaultQualifyingEvent(events));
      }),
    );
  });

  it("order age categories as the app does", () => {
    expect([...AGE_ORDER].reverse().sort(siriAgeOrder)).toEqual(AGE_ORDER);
    fc.assert(
      fc.property(fc.uniqueArray(ageArb, { minLength: 1 }), (ages) => {
        expect([...ages].sort(siriAgeOrder)).toEqual(sortAgeGroups(ages, { includeExtended: true }));
      }),
    );
  });

  it("pick the app's default ranking meet, age category and gender", () => {
    fc.assert(
      fc.property(fc.array(rankingArb, { minLength: 1, maxLength: 12 }), (rankings) => {
        const meet = itemAt(rankings, 0).meet;
        const meetRows = rankings.filter((row) => row.meet === meet);
        const age = siriAgeCategory(distinct(meetRows.map((row) => row.ageCategory)));
        const gender = siriGender(
          distinct(meetRows.filter((row) => row.ageCategory === age).map((row) => row.gender)),
        );
        expect({ meet, age_category: age, gender }).toEqual(computeDefaultRankingFilters(rankings));
      }),
    );
  });

  it("open qualifying totals on the gender and age group the app opens on", () => {
    const screen = fs.readFileSync(path.join(__dirname, "..", "app", "comp-data", "new-qualifying-totals.tsx"), "utf8");
    expect(screen).toContain(`gender: routeParams.gender || "${GENDER}"`);
    expect(screen).toContain(`ageGroup: routeParams.ageGroup || "${AGE_CATEGORY}"`);
  });

  it("are computed in Swift by the steps this file repeats, so a change there must be repeated here", () => {
    expect(swiftDefaults.slice(swiftDefaults.indexOf("    static func event("))).toBe(SWIFT_STEPS);
  });

  it("apply to every filter the person did not give", () => {
    const intents = read("Intents.swift");
    const bodyOf = (name: string) =>
      capture(intents, new RegExp(`^private func ${name}\\([^\\n]*\\n([\\s\\S]*?)^\\}`, "m"));
    const totals = bodyOf("liveQualifyingTotalsResult");
    const rankings = bodyOf("liveRankingsResult");
    for (const body of [totals, rankings]) {
      expect(body).not.toContain("filters.isEmpty");
      expect(body).toContain("filters.ageCategory ?? CompDataDefaults.ageCategory(in:");
    }
    expect(totals).toContain("?? CompDataDefaults.event(in: events)");
    expect(totals).toContain("filters.gender ?? CompDataDefaults.gender");
    expect(rankings).toContain("?? meets.first");
    expect(rankings).toContain("filters.gender ?? CompDataDefaults.gender(in:");
  });
});
