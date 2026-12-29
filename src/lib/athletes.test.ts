import type { LiftResult } from "@/data/types/athletes";
import { UNKNOWN_PLATFORM } from "@/data/types/athletes";
import {
  canonicalizePlatform,
  filterSessionAthletes,
  freshRosterReplacesShown,
  isLiftResult,
  isSamePlatform,
  maxSuccessfulAttempt,
  normalizeAthleteName,
  normalizeLiftResult,
  normalizeLiftResults,
  normalizePlatformKey,
  uniqueAthleteNames,
} from "@/lib/athletes";
import { normalizeName as serverNormalizeName } from "../../convex/lib/names";

const athlete = (
  name: string,
  session?: LiftResult["session"],
): LiftResult => ({
  memberId: name,
  name,
  age: 25,
  club: "Club",
  gender: "M",
  weightClass: "81kg",
  entryTotal: 200,
  adaptive: false,
  session,
});

describe("uniqueAthleteNames", () => {
  it("keeps the first occurrence of each nonempty name with its original spelling", () => {
    const names = ["Zoë", "", "Alex", "Zoë", "Alex", "alex"];
    const roster = names.map((name) => athlete(name));
    expect(uniqueAthleteNames(names)).toEqual(["Zoë", "Alex", "alex"]);
    expect(uniqueAthleteNames(roster)).toEqual(uniqueAthleteNames(names));
    expect(uniqueAthleteNames([])).toEqual([]);
  });
});

describe("normalizeAthleteName", () => {
  it("trims, lowercases and collapses inner whitespace", () => {
    expect(normalizeAthleteName("  Mary  Jane   Doe ")).toBe("mary jane doe");
  });

  it("maps missing names to the empty string", () => {
    expect(normalizeAthleteName(null)).toBe("");
    expect(normalizeAthleteName(undefined)).toBe("");
  });

  it("gives a precomposed and a decomposed accent the same key (#268)", () => {
    const nfc = "José Núñez".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);
    expect(normalizeAthleteName(nfd)).toBe(normalizeAthleteName(nfc));
    expect(normalizeAthleteName(nfd)).toBe("josé núñez".normalize("NFC"));
  });

  it.each([
    "José Núñez",
    "José Núñez".normalize("NFD"),
    "  Mary\u00a0Jane\tDoe\n",
    "ZOË  O\u2019BRIEN",
    "\u212bngstr\u00f6m",
    "\ufeff\u3000Ana\u2028\u2029Lima\u200b ",
    "\u0130STANBUL",
    "",
    "   ",
  ])("matches the server's name key for %j", (name) => {
    expect(normalizeAthleteName(name)).toBe(serverNormalizeName(name));
  });
});

describe("normalizePlatformKey", () => {
  it("trims and lowercases", () => {
    expect(normalizePlatformKey(" Red ")).toBe("red");
  });

  it("maps missing platforms to the empty string", () => {
    expect(normalizePlatformKey(undefined)).toBe("");
  });
});

describe("canonicalizePlatform", () => {
  it.each([
    ["RED ", "Red"],
    ["gold", "Gold"],
    ["stars & stripes", "Stars & Stripes"],
    ["  blue   b ", "Blue B"],
  ])("canonicalizes %j to %j", (input, expected) => {
    expect(canonicalizePlatform(input)).toBe(expected);
  });

  it.each([
    ["\u1F80", "\u1F08\u03B9"],
    ["\u00DFlue", "Sslue"],
  ])("keeps %j stable when its first letter uppercases to two", (input, expected) => {
    expect(canonicalizePlatform(input)).toBe(expected);
    expect(canonicalizePlatform(expected)).toBe(expected);
  });

  it("never remaps an unknown platform to Red", () => {
    expect(canonicalizePlatform("Gold")).toBe("Gold");
    expect(canonicalizePlatform("Platform 3")).toBe("Platform 3");
  });

  it("maps blank and missing platforms to the Unknown constant", () => {
    expect(canonicalizePlatform("   ")).toBe(UNKNOWN_PLATFORM);
    expect(canonicalizePlatform(null)).toBe(UNKNOWN_PLATFORM);
    expect(canonicalizePlatform(undefined)).toBe(UNKNOWN_PLATFORM);
  });
});

describe("isSamePlatform", () => {
  it("treats 'RED ' and 'Red' as the same platform", () => {
    expect(isSamePlatform("RED ", "Red")).toBe(true);
    expect(isSamePlatform("stars  & stripes", "Stars & Stripes")).toBe(true);
  });

  it("keeps Red and Gold apart", () => {
    expect(isSamePlatform("Red", "Gold")).toBe(false);
  });
});

describe("filterSessionAthletes", () => {
  const athletes = [
    athlete("a", { number: 1, platform: "Red" }),
    athlete("b", { number: 1, platform: "Blue" }),
    athlete("c", { number: 2, platform: "Red" }),
    athlete("d"),
  ];

  it("keeps only the athletes on the given session and platform", () => {
    expect(filterSessionAthletes(athletes, 1, "Red").map((a) => a.name)).toEqual(
      ["a"],
    );
  });

  it("matches the platform case-insensitively and ignoring padding", () => {
    expect(
      filterSessionAthletes(athletes, 1, " red ").map((a) => a.name),
    ).toEqual(["a"]);
  });
});

describe("maxSuccessfulAttempt", () => {
  it("returns the heaviest made lift, ignoring misses and gaps", () => {
    expect(maxSuccessfulAttempt([100, -105, null, 103, undefined])).toBe(103);
  });

  it("returns null when nothing was made", () => {
    expect(maxSuccessfulAttempt([-100, null, undefined])).toBeNull();
    expect(maxSuccessfulAttempt([])).toBeNull();
  });
});

describe("isLiftResult", () => {
  it("accepts a session on a platform outside the historical six", () => {
    expect(isLiftResult(athlete("gold", { number: 1, platform: "Gold" }))).toBe(true);
    expect(isLiftResult(athlete("p3", { number: 1, platform: "Platform 3" }))).toBe(true);
    expect(normalizeLiftResults([athlete("gold", { number: 1, platform: "Gold" })])).toHaveLength(1);
  });

  it("rejects a blank platform", () => {
    expect(isLiftResult(athlete("blank", { number: 1, platform: "  " }))).toBe(false);
  });

  it("accepts athletes with and without session metadata", () => {
    expect(isLiftResult(athlete("Jane"))).toBe(true);
    expect(isLiftResult(athlete("Jane", { number: 1, platform: "Red" }))).toBe(true);
  });

  it.each([
    null,
    { ...athlete("Jane"), name: 12 },
    { ...athlete("Jane"), name: " " },
    { ...athlete("Jane"), entryTotal: Infinity },
    { ...athlete("Jane"), session: { number: "1", platform: "Red" } },
    { ...athlete("Jane"), session: { number: 1, platform: 12 } },
    { ...athlete("Jane"), session: { number: 1, platform: "Red", date: {} } },
  ])("rejects malformed rows %p", (row) => {
    expect(isLiftResult(row)).toBe(false);
  });
});

describe("normalizeLiftResult", () => {
  it("defaults nullable columns that older caches stored", () => {
    const legacy = {
      ...athlete("Jane", { number: 1, platform: "Red" }),
      memberId: null,
      club: null,
      entryTotal: null,
      gender: null,
      weightClass: undefined,
      wso: null,
      adaptive: null,
    };
    expect(normalizeLiftResult(legacy)).toEqual({
      ...athlete("Jane", { number: 1, platform: "Red" }),
      memberId: "",
      club: "",
      entryTotal: 0,
      gender: "",
      weightClass: "",
      adaptive: false,
    });
  });

  it("coerces numeric strings and passes valid rows through unchanged", () => {
    expect(normalizeLiftResult({ ...athlete("Jane"), entryTotal: "250" })?.entryTotal).toBe(250);
    expect(normalizeLiftResult(athlete("Jane"))).toEqual(athlete("Jane"));
  });

  it.each([
    null,
    "Jane",
    { ...athlete("Jane"), name: " " },
    { ...athlete("Jane"), session: { number: 1, platform: "" } },
  ])("still rejects unsalvageable rows %p", (row) => {
    expect(normalizeLiftResult(row)).toBeNull();
  });

  it("drops only unsalvageable rows from a list", () => {
    const rows = [athlete("Jane"), { ...athlete("Jo"), club: null }, { name: "" }];
    expect(normalizeLiftResults(rows).map((row) => row.name)).toEqual(["Jane", "Jo"]);
  });
});

describe("freshRosterReplacesShown", () => {
  it("keeps shown athletes over an empty answer", () => {
    expect(freshRosterReplacesShown(0, 12)).toBe(false);
  });

  it("takes an empty answer when nothing is shown", () => {
    expect(freshRosterReplacesShown(0, 0)).toBe(true);
  });

  it("takes any non-empty answer", () => {
    expect(freshRosterReplacesShown(3, 12)).toBe(true);
  });
});
