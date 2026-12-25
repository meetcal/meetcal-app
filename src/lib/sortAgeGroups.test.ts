import { formatAgeGroupLabel, sortAgeGroups } from "@/lib/sortAgeGroups";

describe("sortAgeGroups", () => {
  it("orders known age groups by competitive progression", () => {
    expect(sortAgeGroups(["senior", "junior", "youth", "u15"])).toEqual([
      "u15",
      "youth",
      "junior",
      "senior",
    ]);
  });

  it("is case-insensitive for known groups", () => {
    expect(sortAgeGroups(["Senior", "U15"])).toEqual(["U15", "Senior"]);
  });

  it("places collegiate, university, U23 and U25 between youth and senior", () => {
    expect(
      sortAgeGroups(["Senior", "U25", "U23", "University", "Junior", "Collegiate", "Youth"]),
    ).toEqual(["Youth", "Collegiate", "Junior", "University", "U23", "U25", "Senior"]);
  });

  it("sorts masters groups numerically and after standard groups", () => {
    expect(
      sortAgeGroups(["Masters 50", "senior", "Masters 35", "Masters 40"]),
    ).toEqual(["senior", "Masters 35", "Masters 40", "Masters 50"]);
  });

  it("sorts unknown non-masters groups alphabetically before masters", () => {
    expect(sortAgeGroups(["Masters 35", "Adaptive"])).toEqual([
      "Adaptive",
      "Masters 35",
    ]);
  });
});

describe("formatAgeGroupLabel", () => {
  it("upper-cases numbered under-age groups", () => {
    expect(formatAgeGroupLabel("u13")).toBe("U13");
    expect(formatAgeGroupLabel("u15")).toBe("U15");
    expect(formatAgeGroupLabel("u17")).toBe("U17");
    expect(formatAgeGroupLabel("u23")).toBe("U23");
    expect(formatAgeGroupLabel("U25")).toBe("U25");
  });

  it("capitalises word groups, including ones starting with u", () => {
    expect(formatAgeGroupLabel("senior")).toBe("Senior");
    expect(formatAgeGroupLabel("youth")).toBe("Youth");
    expect(formatAgeGroupLabel("university")).toBe("University");
    expect(formatAgeGroupLabel("University")).toBe("University");
  });

  it("returns an empty string for a missing age group", () => {
    expect(formatAgeGroupLabel(undefined)).toBe("");
    expect(formatAgeGroupLabel("")).toBe("");
  });
});
