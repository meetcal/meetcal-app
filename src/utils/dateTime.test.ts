/**
 * @jest-environment-options {"deviceTimeZone": "America/Los_Angeles"}
 */
import {
  getTimeZoneAbbreviation,
  getAnywhereOnEarthDate,
  formatDayTitle,
  formatIsoDateTitle,
  calculateInitialPage,
  meetCalendarDateAnchor,
  getHistoryCutoffDate,
  getCalendarDateInTimeZone,
  YEAR_BESTS_YEARS,
} from "@/utils/dateTime";
import type { DaySchedule, Schedule } from "@/types/schedule";

it("runs on a US device zone", () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("America/Los_Angeles");
  expect(new Date("2026-06-20").getDate()).toBe(19);
});

const day = (overrides: Partial<DaySchedule>): DaySchedule =>
  ({ date: "", ...overrides }) as DaySchedule;

describe("getTimeZoneAbbreviation", () => {
  it("uses the provided instant for DST vs standard abbreviations", () => {
    expect(
      getTimeZoneAbbreviation(
        "America/New_York",
        new Date("2026-01-15T17:00:00.000Z"),
      ),
    ).toBe("EST");
    expect(
      getTimeZoneAbbreviation(
        "America/New_York",
        new Date("2026-07-15T16:00:00.000Z"),
      ),
    ).toBe("EDT");
  });

  it("labels a zone with no lettered en-US name by its offset at the instant", () => {
    const january = new Date("2026-01-15T03:00:00.000Z");
    const july = new Date("2026-07-15T03:00:00.000Z");
    expect(getTimeZoneAbbreviation("Asia/Tokyo", july)).toBe("GMT+9");
    expect(getTimeZoneAbbreviation("Asia/Kolkata", july)).toBe("GMT+5:30");
    expect(getTimeZoneAbbreviation("Asia/Kathmandu", july)).toBe("GMT+5:45");
    expect(getTimeZoneAbbreviation("Australia/Sydney", january)).toBe("GMT+11");
    expect(getTimeZoneAbbreviation("Australia/Sydney", july)).toBe("GMT+10");
    expect(getTimeZoneAbbreviation("Pacific/Auckland", january)).toBe("GMT+13");
    expect(getTimeZoneAbbreviation("America/St_Johns", january)).toBe("GMT-3:30");
    expect(getTimeZoneAbbreviation("Europe/London", july)).toBe("GMT+1");
    expect(getTimeZoneAbbreviation("Europe/London", january)).toBe("GMT");
    expect(getTimeZoneAbbreviation("America/Puerto_Rico", july)).toBe("AST");
    expect(getTimeZoneAbbreviation("Pacific/Honolulu", july)).toBe("HST");
    expect(getTimeZoneAbbreviation("UTC", july)).toBe("UTC");
  });
});

describe("formatDayTitle", () => {
  it("prefers fullDate over date", () => {
    expect(
      formatDayTitle(day({ date: "ignored", fullDate: "2026-07-04" })),
    ).toBe("Saturday, Jul 4");
  });

  it("falls back to the raw date when unparseable", () => {
    expect(formatDayTitle(day({ date: "TBD" }))).toBe("TBD");
  });
});

describe("formatIsoDateTitle", () => {
  it("returns null for a day that does not exist, with or without a time", () => {
    expect(formatIsoDateTitle("2026-02-30")).toBeNull();
    expect(formatIsoDateTitle("2026-02-30T10:00:00")).toBeNull();
  });

  it("returns null for input it cannot parse", () => {
    expect(formatIsoDateTitle("TBD")).toBeNull();
    expect(formatIsoDateTitle("")).toBeNull();
  });
});

describe("meetCalendarDateAnchor", () => {
  it("anchors at noon UTC so every US meet zone reads back the same day", () => {
    const anchor = meetCalendarDateAnchor("2026-06-20")!;
    expect(anchor.toISOString()).toBe("2026-06-20T12:00:00.000Z");
    for (const timeZone of [
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "America/Anchorage",
      "Pacific/Honolulu",
      "UTC",
    ]) {
      expect(
        anchor.toLocaleDateString("en-US", { timeZone, day: "numeric" }),
      ).toBe("20");
    }
  });

  it("reads a calendar day and nothing longer", () => {
    expect(meetCalendarDateAnchor("2026-06-20T00:00:00Z")).toBeNull();
    expect(meetCalendarDateAnchor("2026-06-20 anything")).toBeNull();
    expect(meetCalendarDateAnchor("TBD")).toBeNull();
    expect(meetCalendarDateAnchor(null)).toBeNull();
  });
});

describe("calculateInitialPage in the meet timezone", () => {
  const schedule = [
    day({ date: "d1", fullDate: "2026-06-20" }),
    day({ date: "d2", fullDate: "2026-06-21" }),
  ] as Schedule;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("stays on a day until it has ended everywhere when the meet's zone is unknown", () => {
    jest.setSystemTime(new Date("2026-06-21T11:59:00Z"));
    expect(calculateInitialPage(schedule)).toBe(0);
    jest.setSystemTime(new Date("2026-06-21T12:00:00Z"));
    expect(calculateInitialPage(schedule)).toBe(1);
  });

  it("advances once the meet timezone rolls over", () => {
    jest.setSystemTime(new Date("2026-06-21T07:30:00Z"));
    expect(calculateInitialPage(schedule, "America/Los_Angeles")).toBe(1);
  });
});

describe("calculateInitialPage for a meet east of the date line", () => {
  const schedule = [
    day({ date: "d1", fullDate: "2026-06-20" }),
    day({ date: "d2", fullDate: "2026-06-21" }),
  ] as Schedule;

  afterEach(() => {
    jest.useRealTimers();
  });

  it("opens on the meet's day in Tokyo while it is still the day before here", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-06-21T00:30:00Z"));
    expect(calculateInitialPage(schedule, "Asia/Tokyo")).toBe(1);
    expect(calculateInitialPage(schedule, "America/Los_Angeles")).toBe(0);
  });
});

describe("getAnywhereOnEarthDate", () => {
  it("is the calendar date at UTC-12, the last zone a day ends in", () => {
    expect(getAnywhereOnEarthDate(new Date("2026-06-21T11:59:00Z"))).toBe("2026-06-20");
    expect(getAnywhereOnEarthDate(new Date("2026-06-21T12:00:00Z"))).toBe("2026-06-21");
  });
});

describe("getHistoryCutoffDate", () => {
  it("returns the same calendar date N years earlier", () => {
    expect(
      getHistoryCutoffDate(2, new Date("2026-06-20T12:00:00Z")),
    ).toBe("2024-06-20");
    expect(
      getHistoryCutoffDate(YEAR_BESTS_YEARS, new Date("2026-06-20T12:00:00Z")),
    ).toBe("2025-06-20");
  });

  it("is UTC-stable across the device-midnight boundary", () => {
    expect(getHistoryCutoffDate(1, new Date("2026-01-01T00:00:00Z"))).toBe(
      "2025-01-01",
    );
    expect(getHistoryCutoffDate(1, new Date("2026-01-01T23:59:59Z"))).toBe(
      "2025-01-01",
    );
  });

  it("normalizes Feb 29 to Mar 1 rather than producing an invalid date", () => {
    expect(getHistoryCutoffDate(1, new Date("2024-02-29T12:00:00Z"))).toBe(
      "2023-03-01",
    );
  });
});

describe("getCalendarDateInTimeZone", () => {
  it("reads the given instant's calendar date in the meet zone, not the device zone", () => {
    const now = new Date("2026-07-17T03:30:00Z");
    expect(getCalendarDateInTimeZone("America/New_York", now)).toBe("2026-07-16");
    expect(getCalendarDateInTimeZone("Asia/Tokyo", now)).toBe("2026-07-17");
    expect(getCalendarDateInTimeZone("UTC", now)).toBe("2026-07-17");
  });

  it("flips exactly at the meet-zone midnight", () => {
    expect(
      getCalendarDateInTimeZone("America/Chicago", new Date("2026-03-09T04:59:59Z")),
    ).toBe("2026-03-08");
    expect(
      getCalendarDateInTimeZone("America/Chicago", new Date("2026-03-09T05:00:00Z")),
    ).toBe("2026-03-09");
  });
});
