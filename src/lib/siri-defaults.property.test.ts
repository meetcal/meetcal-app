import fs from "fs";
import path from "path";

import * as fc from "fast-check";

import { defaultQualifyingEvent } from "@/lib/comp-data-filters";
import type { IntlRanking } from "@/lib/database/fetchIntlRankings";
import { computeDefaultRankingFilters } from "@/lib/rankings-filters";
import { sortAgeGroups } from "@/lib/sortAgeGroups";
import { itemAt } from "@/test-support/checked-access";
import { capture, readIntentSource } from "@/test-support/swift-source";

const swiftDefaults = capture(readIntentSource("Entities.swift"), /^enum CompDataDefaults \{\n([\s\S]*?)^\}/m);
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
const RECORD_TYPE = swiftString("recordType");
const AGE_ORDER = swiftList("ageCategoryOrder");
const NOT_IN_RECORDS_ORDER = Array.from(
  capture(swiftDefaults, /static let recordsAgeCategoryOrder = ageCategoryOrder\.filter \{ !\[(.*)\]\.contains\(\$0\) \}$/m).matchAll(/"([^"]*)"/g),
  (match) => itemAt(match, 1),
);
const RECORDS_AGE_ORDER = AGE_ORDER.filter((age) => !NOT_IN_RECORDS_ORDER.includes(age));

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
const distinct = (values: string[]) => Array.from(new Set(values));

function siriEvent(events: readonly string[]): string | undefined {
  const season = (event: string) => Number(SEASON.exec(event)?.[0] ?? 0);
  const sorted = [...events].sort((a, b) => season(b) - season(a) || byName(a, b));
  const preferred = EVENT_PATTERNS.map((pattern) => sorted.find((event) => pattern.test(event)));
  return preferred.find((event) => event !== undefined) ?? sorted[0];
}

function siriAgeRank(category: string, order: readonly string[]): number {
  const name = category.toLowerCase();
  const known = order.indexOf(name);
  return known >= 0 ? known : order.length + (name.startsWith("masters") ? 1 : 0);
}

function siriAgeOrder(order: readonly string[]) {
  return (a: string, b: string): number => {
    const rank = siriAgeRank(a, order);
    if (rank !== siriAgeRank(b, order)) return rank - siriAgeRank(b, order);
    const ages = [a, b].map((category) => Number(/[0-9]+/.exec(category)?.[0]));
    const comparesAges = rank > order.length && ages.every(Number.isFinite);
    return comparesAges ? itemAt(ages, 0) - itemAt(ages, 1) : byName(a, b);
  };
}

type Row = { list: string; ageCategory: string; gender: string; weightClass: string };
type Given = Partial<Row>;
type Choice = Omit<Row, "weightClass">;
type Preferred = (lists: string[]) => string | undefined;

const matchingRows = <T extends Row>(rows: readonly T[], given: Given): T[] =>
  rows.filter(
    (row) =>
      (given.list ?? row.list) === row.list &&
      (given.ageCategory ?? row.ageCategory) === row.ageCategory &&
      (given.gender ?? row.gender) === row.gender &&
      (given.weightClass ?? row.weightClass) === row.weightClass,
  );

function siriChoice(rows: readonly Row[], given: Given, preferred: Preferred, order = AGE_ORDER): Partial<Choice> {
  const matching = matchingRows(rows, given);
  if (matching.length === 0) return { list: given.list, ageCategory: given.ageCategory, gender: given.gender };
  const list = preferred(distinct(matching.map((row) => row.list)));
  const listRows = matching.filter((row) => row.list === list);
  const ages = distinct(listRows.map((row) => row.ageCategory));
  const ageCategory = ages.includes(AGE_CATEGORY) ? AGE_CATEGORY : ages.sort(siriAgeOrder(order))[0];
  const ageRows = listRows.filter((row) => row.ageCategory === ageCategory);
  const genders = distinct(ageRows.map((row) => row.gender));
  return { list, ageCategory, gender: genders.includes(GENDER) ? GENDER : genders.sort(byName)[0] };
}

function screenChoice(rows: readonly Row[], given: Given, defaultList: (lists: string[]) => string, extended: boolean): Choice {
  const matching = matchingRows(rows, given);
  const list = defaultList(distinct(matching.map((row) => row.list)));
  const listRows = matching.filter((row) => row.list === list);
  const ages = sortAgeGroups(distinct(listRows.map((row) => row.ageCategory)), { includeExtended: extended });
  const ageCategory = ages.includes("Senior") ? "Senior" : itemAt(ages, 0);
  const genders = distinct(listRows.filter((row) => row.ageCategory === ageCategory).map((row) => row.gender));
  return { list, ageCategory, gender: genders.includes("Men") ? "Men" : "Women" };
}

const SWIFT_STEPS = `    static func totals(in rows: [APIQualifyingTotalRow], given: CompDataFilters) -> CompDataList<APIQualifyingTotalRow> {
        list(in: rows, given: given, preferred: event(in:)) {
            CompDataKey(list: $0.event_name, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func rankings(in rows: [APIIntlRankingRow], given: CompDataFilters) -> CompDataList<APIIntlRankingRow> {
        list(in: rows, given: given, preferred: { $0.first }) {
            CompDataKey(list: $0.meet, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func standards(in rows: [APIStandardRow], given: CompDataFilters) -> CompDataList<APIStandardRow> {
        list(in: rows, given: given, preferred: { $0.first }) {
            CompDataKey(list: nil, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func records(in rows: [APIRecordRow], given: CompDataFilters) -> CompDataList<APIRecordRow> {
        list(in: rows, given: given, preferred: recordType(in:), ageOrder: recordsAgeCategoryOrder) {
            CompDataKey(list: $0.record_type, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func list<Row>(
        in rows: [Row],
        given: CompDataFilters,
        preferred: ([String]) -> String?,
        ageOrder: [String] = ageCategoryOrder,
        key: (Row) -> CompDataKey
    ) -> CompDataList<Row> {
        let askedLists = given.list.map { SpokenName.matches($0, in: distinct(rows.map { key($0).list })) }
        let matching = rows.filter { row in
            let key = key(row)
            return askedLists.map { $0.contains(key.list ?? "") } ?? true
                && isSame(key.ageCategory, given.ageCategory)
                && isSame(key.gender, given.gender)
                && isSame(key.weightClass.map(weightClassKey), given.weightClass.map(weightClassKey))
        }
        guard !matching.isEmpty else {
            return CompDataList(
                name: given.list,
                ageCategory: given.ageCategory,
                gender: given.gender,
                weightClass: given.weightClass,
                rows: []
            )
        }
        let name = preferred(distinct(matching.map { key($0).list }))
        let listRows = matching.filter { key($0).list == name }
        let ageCategory = ageCategory(in: distinct(listRows.map { key($0).ageCategory }), order: ageOrder)
        let ageRows = listRows.filter { key($0).ageCategory == ageCategory }
        let gender = gender(in: distinct(ageRows.map { key($0).gender }))
        return CompDataList(
            name: name,
            ageCategory: ageCategory,
            gender: gender,
            weightClass: given.weightClass,
            rows: ageRows.filter { key($0).gender == gender }
        )
    }

    private static func isSame(_ value: String?, _ asked: String?) -> Bool {
        guard let asked else { return true }
        return value?.caseInsensitiveCompare(asked) == .orderedSame
    }

    private static func distinct(_ values: [String?]) -> [String] {
        var seen = Set<String>()
        return values.compactMap { $0 }.filter { seen.insert($0).inserted }
    }

    static func recordType(in types: [String]) -> String? {
        types.contains(recordType) ? recordType : types.min(by: precedes)
    }

    static func event(in events: [String]) -> String? {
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

    static func ageCategory(in categories: [String], order: [String]) -> String? {
        categories.contains(ageCategory) ? ageCategory : categories.min { isYounger($0, $1, order: order) }
    }

    private static func isYounger(_ lhs: String, _ rhs: String, order: [String]) -> Bool {
        let ranks = (ageRank(lhs, order: order), ageRank(rhs, order: order))
        if ranks.0 != ranks.1 { return ranks.0 < ranks.1 }
        guard ranks.0 > order.count, let lhsAge = firstNumber(in: lhs), let rhsAge = firstNumber(in: rhs)
        else { return precedes(lhs, rhs) }
        return lhsAge < rhsAge
    }

    private static func ageRank(_ category: String, order: [String]) -> Int {
        let name = category.lowercased()
        return order.firstIndex(of: name) ?? order.count + (name.hasPrefix("masters") ? 1 : 0)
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

const SPOKEN_NAME_STEPS = `    static func matches(_ spoken: String, in names: [String]) -> [String] {
        let asked = words(spoken)
        guard !asked.isEmpty else { return [] }
        let exact = names.filter { words($0) == asked }
        guard exact.isEmpty else { return exact }
        return names.filter { name in
            let known = words(name)
            return asked.allSatisfy { word in known.contains { $0.hasPrefix(word) } }
        }
    }

    private static func words(_ name: String) -> [String] {
        name.lowercased()
            .filter { $0 != "'" && $0 != "’" }
            .split { !$0.isLetter && !$0.isNumber }
            .map(String.init)
    }
`;

const spokenWords = (name: string) => name.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

function spokenMatches(spoken: string, names: readonly string[]): string[] {
  const asked = spokenWords(spoken);
  if (asked.length === 0) return [];
  const exact = names.filter((name) => spokenWords(name).join(" ") === asked.join(" "));
  if (exact.length > 0) return exact;
  return names.filter((name) => asked.every((word) => spokenWords(name).some((known) => known.startsWith(word))));
}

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
const rankingAgeArb = fc.constantFrom("U15", "U17", "Youth", "Junior", "University", "Senior");
const weightClassArb = fc.constantFrom("45kg", "53kg", "60kg", "110kg");

function askedArb(listArb: fc.Arbitrary<string>, ages: fc.Arbitrary<string>) {
  const row = fc.record({
    list: listArb,
    ageCategory: ages,
    gender: fc.constantFrom("Men", "Women"),
    weightClass: weightClassArb,
  });
  return fc.array(row, { minLength: 1, maxLength: 14 }).chain((rows) =>
    fc.record({
      rows: fc.constant(rows),
      given: fc.constantFrom(...rows).chain((asked) =>
        fc.record(
          {
            list: fc.constant(asked.list),
            ageCategory: fc.constant(asked.ageCategory),
            gender: fc.constant(asked.gender),
            weightClass: fc.constant(asked.weightClass),
          },
          { requiredKeys: [] },
        ),
      ),
    }),
  );
}

const asRanking = (row: Row): IntlRanking => ({
  meet: row.list,
  ageCategory: row.ageCategory as IntlRanking["ageCategory"],
  gender: row.gender as IntlRanking["gender"],
  weightClass: row.weightClass,
  ranking: 1,
  name: "Lifter",
  total: 200,
  percentA: 90,
});

const readScreen = (file: string) =>
  fs.readFileSync(path.join(__dirname, "..", "app", "comp-data", file), "utf8");
const DEFAULT_RECORD_FEDERATION = capture(
  fs.readFileSync(path.join(__dirname, "database", "fetch-records.ts"), "utf8"),
  /^export const DEFAULT_RECORD_FEDERATION = '(.*)';$/m,
);

describe("the list Siri answers from (`CompDataDefaults` in plugins/ios-app-intents/Entities.swift)", () => {
  it("is the app's default qualifying event, age group and gender among the rows that match what was asked", () => {
    fc.assert(
      fc.property(askedArb(eventArb, ageArb), ({ rows, given }) => {
        expect(siriChoice(rows, given, siriEvent)).toEqual(screenChoice(rows, given, defaultQualifyingEvent, true));
      }),
    );
  });

  it("is the app's default ranking meet, age category and gender among the rows that match what was asked", () => {
    fc.assert(
      fc.property(askedArb(fc.constantFrom("Worlds", "Pan Ams", "Youth Cup"), rankingAgeArb), ({ rows, given }) => {
        const { list, ageCategory, gender } = siriChoice(rows, given, (meets) => meets[0]);
        expect({ meet: list, age_category: ageCategory, gender }).toEqual(
          computeDefaultRankingFilters(matchingRows(rows, given).map(asRanking)),
        );
      }),
    );
  });

  it("is the app's default record federation, age group and gender among the rows that match what was asked", () => {
    const siriRecordType: Preferred = (types) => (types.includes(RECORD_TYPE) ? RECORD_TYPE : types.sort(byName)[0]);
    const appFederation = (types: string[]) =>
      types.includes(DEFAULT_RECORD_FEDERATION) ? DEFAULT_RECORD_FEDERATION : itemAt(types.sort(byName), 0);
    fc.assert(
      fc.property(askedArb(fc.constantFrom("USAW", "UMWF", "IWF"), ageArb), ({ rows, given }) => {
        expect(siriChoice(rows, given, siriRecordType, RECORDS_AGE_ORDER)).toEqual(
          screenChoice(rows, given, appFederation, false),
        );
      }),
    );
  });

  it("names only what was asked when nothing matches", () => {
    const rows = [{ list: "Worlds", ageCategory: "Senior", gender: "Men", weightClass: "60kg" }];
    expect(siriChoice(rows, { list: "Worlds", ageCategory: "Youth" }, (meets) => meets[0])).toEqual({
      list: "Worlds",
      ageCategory: "Youth",
      gender: undefined,
    });
  });

  it("orders age categories as the app does", () => {
    expect([...AGE_ORDER].reverse().sort(siriAgeOrder(AGE_ORDER))).toEqual(AGE_ORDER);
    fc.assert(
      fc.property(fc.uniqueArray(ageArb, { minLength: 1 }), (ages) => {
        expect([...ages].sort(siriAgeOrder(AGE_ORDER))).toEqual(sortAgeGroups(ages, { includeExtended: true }));
        expect([...ages].sort(siriAgeOrder(RECORDS_AGE_ORDER))).toEqual(sortAgeGroups(ages));
      }),
    );
  });

  it("starts from the gender and age group each screen opens on", () => {
    const totals = readScreen("new-qualifying-totals.tsx");
    expect(totals).toContain(`gender: routeParams.gender || "${GENDER}"`);
    expect(totals).toContain(`ageGroup: routeParams.ageGroup || "${AGE_CATEGORY}"`);
    const standards = readScreen("new-standards.tsx");
    expect(standards).toContain(`gender: routeParams.gender || "${GENDER.toLowerCase()}"`);
    expect(standards).toContain(`ageGroup: routeParams.ageGroup || "${AGE_CATEGORY.toLowerCase()}"`);
    const records = readScreen("records.tsx");
    expect(records).toContain(`gender: "${GENDER}" as Gender,\n      ageGroup: "${AGE_CATEGORY}"`);
    expect(records).toContain("sortAgeGroups(Object.keys(allRecords))");
  });

  it("is chosen in Swift by the steps this file repeats, so a change there must be repeated here", () => {
    expect(swiftDefaults.slice(swiftDefaults.indexOf("    static func totals("))).toBe(SWIFT_STEPS);
  });

  it.each([
    ["liveQualifyingTotalsResult", "totals"],
    ["liveStandardsResult", "standards"],
    ["liveRankingsResult", "rankings"],
    ["liveRecordsResult", "records"],
  ])("is the only selection %s makes", (name, choose) => {
    const body = capture(readIntentSource("Intents.swift"), new RegExp(`^private func ${name}\\([^\\n]*\\n([\\s\\S]*?)^\\}`, "m"));
    expect(body).toMatch(
      new RegExp(`^    let apiRows = try await MeetCalAPI\\.shared\\.\\w+\\(\\)\\n    let list = CompDataDefaults\\.${choose}\\(in: apiRows, given: filters\\)\\n`),
    );
    expect(body.match(/\bapiRows\b(?!\.map\(\\\.age_category\))/g)).toHaveLength(2);
    expect(body).not.toMatch(/\.filter\b|filters\./);
  });

  it("is what every live answer shows and describes", () => {
    const body = capture(readIntentSource("Intents.swift"), /^private func liveCompDataAnswer<Row>\(([\s\S]*?)^\}/m);
    expect(body).toContain("let rows = list.rows.prefix(set.rowLimit).map(row)\n");
    expect(body).toContain("subtitle: filterSubtitle(list.labels)");
    expect(body).not.toMatch(/\.filter\b|filters\.(?!ageCategory,$)/m);
  });
});

describe("the name Siri hears (`SpokenName` in plugins/ios-app-intents/Entities.swift)", () => {
  const events = ["2027 Nationals (Adaptive)", "2027 Nationals", "2027 Master's Pan Ams"];

  it.each([
    ["2027 nationals", ["2027 Nationals"]],
    ["nationals", ["2027 Nationals (Adaptive)", "2027 Nationals"]],
    ["adaptive nationals", ["2027 Nationals (Adaptive)"]],
    ["masters pan am", ["2027 Master's Pan Ams"]],
    ["worlds", []],
    ["-", []],
  ])("resolves %p to %p", (spoken, expected) => {
    expect(spokenMatches(spoken, events)).toEqual(expected);
  });

  it("answers an event's own name with that event alone, whatever longer names it starts", () => {
    fc.assert(
      fc.property(fc.uniqueArray(eventArb, { minLength: 1, selector: (name) => spokenWords(name).join(" ") }), (names) => {
        for (const name of names) expect(spokenMatches(name.toUpperCase(), names)).toEqual([name]);
      }),
    );
  });

  it("is matched in Swift by the steps this file repeats", () => {
    expect(capture(readIntentSource("Entities.swift"), /^enum SpokenName \{\n([\s\S]*?)^\}/m)).toBe(SPOKEN_NAME_STEPS);
  });
});
