import {
  convertZonedLocalToUTC,
  formatGmtOffset,
  getOffsetMinutesAtInstant,
  getTimeZoneAbbreviation,
  isValidTimeZone,
  knownMeetZone,
  meetTimeZoneLabel,
  parseClockTime,
  parseMeetCalendarDay,
  resolvedMeetTimeZone,
} from "@/utils/timezone";
import { itemAt } from '@/test-support/checked-access';

describe("timezone utilities", () => {
  describe("parseClockTime", () => {
    it("parses 12-hour AM/PM times", () => {
      expect(parseClockTime("8:00 AM")).toEqual({ hour: 8, minute: 0 });
      expect(parseClockTime("12:00 AM")).toEqual({ hour: 0, minute: 0 });
      expect(parseClockTime("12:00 PM")).toEqual({ hour: 12, minute: 0 });
    });

    it("parses 12-hour times that carry seconds", () => {
      expect(parseClockTime("9:00:00 AM")).toEqual({ hour: 9, minute: 0 });
      expect(parseClockTime("12:30:45 PM")).toEqual({ hour: 12, minute: 30 });
      expect(parseClockTime("12:00:00 AM")).toEqual({ hour: 0, minute: 0 });
    });

  it("parses 24-hour times", () => {
    expect(parseClockTime("13:30")).toEqual({ hour: 13, minute: 30 });
    expect(parseClockTime("08:00:00")).toEqual({ hour: 8, minute: 0 });
  });

  it("rejects invalid clock strings", () => {
    expect(() => parseClockTime("25:00")).toThrow("Invalid time");
    expect(() => parseClockTime("not-a-time")).toThrow("Invalid time");
  });

  it.each(["0:30 AM", "13:00 PM", "12:60 PM", "12:30:60 PM", "x3:00 PM", "3:00 PMx", "x13:30", "13:30x"])(
    "rejects %p",
    (time) => {
      expect(() => parseClockTime(time)).toThrow("Invalid time");
    },
  );

  it("reads a lowercase period and ignores surrounding whitespace", () => {
    expect(parseClockTime("  3:05 pm ")).toEqual({ hour: 15, minute: 5 });
    expect(parseClockTime("11:59PM")).toEqual({ hour: 23, minute: 59 });
  });
  });

  describe("convertZonedLocalToUTC", () => {
    it("handles DST spring-forward boundary in New York", () => {
      const saturday = convertZonedLocalToUTC(
        "2026-03-07",
        "8:00 AM",
        "America/New_York",
      );
      const sunday = convertZonedLocalToUTC(
        "2026-03-08",
        "8:00 AM",
        "America/New_York",
      );

      expect(saturday.toISOString()).toBe("2026-03-07T13:00:00.000Z");
      expect(sunday.toISOString()).toBe("2026-03-08T12:00:00.000Z");
    });

    it("uses earlier instant for fall-back ambiguous hour", () => {
      const ambiguous = convertZonedLocalToUTC(
        "2026-11-01",
        "1:30 AM",
        "America/New_York",
      );
      expect(ambiguous.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    });

    it("normalizes nonexistent spring-forward hour to the next valid local time", () => {
      const missing = convertZonedLocalToUTC(
        "2026-03-08",
        "2:30 AM",
        "America/New_York",
      );

      expect(
        missing.toLocaleString("en-US", {
          timeZone: "America/New_York",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        }),
      ).toBe("3:30 AM");
    });

    it("accepts a real leap day", () => {
      expect(
        convertZonedLocalToUTC("2028-02-29", "10:00 AM", "America/New_York").toISOString(),
      ).toBe("2028-02-29T15:00:00.000Z");
    });

    it("rejects calendar dates that do not exist instead of rolling them into another day", () => {
      for (const date of ["2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10", "2026-06-00"]) {
        expect(() => convertZonedLocalToUTC(date, "10:00 AM", "America/New_York")).toThrow(
          `Invalid date: ${date}`,
        );
      }
    });

    it("rejects an unknown IANA zone rather than guessing an offset", () => {
      expect(() => convertZonedLocalToUTC("2026-06-20", "10:00 AM", "Mars/Olympus")).toThrow();
    });

    it("keeps Arizona offsets stable across DST periods", () => {
      const jan = convertZonedLocalToUTC(
        "2026-01-15",
        "8:00 AM",
        "America/Phoenix",
      );
      const jul = convertZonedLocalToUTC(
        "2026-07-15",
        "8:00 AM",
        "America/Phoenix",
      );

      expect(jan.toISOString()).toBe("2026-01-15T15:00:00.000Z");
      expect(jul.toISOString()).toBe("2026-07-15T15:00:00.000Z");
    });
  });

  describe("getOffsetMinutesAtInstant", () => {
    it("returns identical offsets for Phoenix in winter and summer", () => {
      const winterOffset = getOffsetMinutesAtInstant(
        "America/Phoenix",
        new Date("2026-01-15T15:00:00.000Z"),
      );
      const summerOffset = getOffsetMinutesAtInstant(
        "America/Phoenix",
        new Date("2026-07-15T15:00:00.000Z"),
      );

      expect(winterOffset).toBe(-420);
      expect(summerOffset).toBe(-420);
    });

    it("returns a whole-minute offset for an instant between minutes", () => {
      expect(
        getOffsetMinutesAtInstant("America/Chicago", new Date("2026-06-20T15:00:18.144Z")),
      ).toBe(-300);
    });
  });

  describe("on an ICU build that resolves hour12:false to h24", () => {
    const RealDateTimeFormat = Intl.DateTimeFormat;

    function loadWithH24Formatter(): typeof import("@/utils/timezone") {
      function H24DateTimeFormat(
        this: unknown,
        locale?: string,
        options?: Intl.DateTimeFormatOptions,
      ) {
        const real = new RealDateTimeFormat(locale, options);
        if (!options || options.hour12 !== false) return real;
        return {
          formatToParts: (value?: Date) =>
            real
              .formatToParts(value)
              .map((part) =>
                part.type === "hour" && part.value === "00"
                  ? { ...part, value: "24" }
                  : part,
              ),
        } as unknown as Intl.DateTimeFormat;
      }

      (Intl as { DateTimeFormat: unknown }).DateTimeFormat =
        H24DateTimeFormat as unknown as typeof Intl.DateTimeFormat;

      let loaded!: typeof import("@/utils/timezone");
      jest.isolateModules(() => {
        loaded = require("@/utils/timezone");
      });
      return loaded;
    }

    afterEach(() => {
      (Intl as { DateTimeFormat: unknown }).DateTimeFormat = RealDateTimeFormat;
    });

    it("still reports the real offset at meet-local midnight", () => {
      const tz = loadWithH24Formatter();

      expect(
        tz.getOffsetMinutesAtInstant(
          "America/Denver",
          new Date("2026-06-20T06:00:00.000Z"),
        ),
      ).toBe(-360);
    });

    it("still resolves a midnight session on a DST fall-back day", () => {
      const tz = loadWithH24Formatter();

      expect(
        tz
          .convertZonedLocalToUTC("2026-11-01", "12:00 AM", "America/New_York")
          .toISOString(),
      ).toBe("2026-11-01T04:00:00.000Z");
    });
  });
});

describe("timezone input assertions", () => {
  const instant = new Date("2026-06-20T16:00:00.000Z");

  it.each([undefined, null, 5, "", "   "])(
    "throws for a missing zone (%p) instead of using the device zone",
    (zone) => {
      expect(() => getOffsetMinutesAtInstant(zone as unknown as string, instant)).toThrow(
        `Invalid time zone: ${JSON.stringify(zone)}`,
      );
      expect(() =>
        convertZonedLocalToUTC("2026-06-20", "10:00 AM", zone as unknown as string),
      ).toThrow(/Invalid time zone/);
    },
  );

  it("still throws for an unknown IANA id", () => {
    expect(() => getOffsetMinutesAtInstant("Mars/Olympus", instant)).toThrow();
  });

  it.each(["America/New_York", "Pacific/Honolulu", "UTC"])("accepts the zone %p", (zone) => {
    expect(isValidTimeZone(zone)).toBe(true);
  });

  it.each([undefined, null, 5, "", "   ", "Mars/Olympus", "__proto__"])(
    "rejects %p as a zone instead of throwing",
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(false);
    },
  );
});

describe("parts formatter cache", () => {
  const RealDateTimeFormat = Intl.DateTimeFormat;

  afterEach(() => {
    (Intl as { DateTimeFormat: unknown }).DateTimeFormat = RealDateTimeFormat;
  });

  it("keeps at most PARTS_FORMATTER_CACHE_LIMIT formatters, evicting the oldest", () => {
    let constructed = 0;
    function CountingDateTimeFormat(locale?: string, options?: Intl.DateTimeFormatOptions) {
      constructed += 1;
      return new RealDateTimeFormat(locale, options);
    }
    (Intl as { DateTimeFormat: unknown }).DateTimeFormat =
      CountingDateTimeFormat as unknown as typeof Intl.DateTimeFormat;

    let tz!: typeof import("@/utils/timezone");
    jest.isolateModules(() => {
      tz = require("@/utils/timezone");
    });
    const zones = Intl.supportedValuesOf("timeZone").slice(0, tz.PARTS_FORMATTER_CACHE_LIMIT + 1);
    const instant = new Date("2026-06-20T16:00:00.000Z");

    tz.getOffsetMinutesAtInstant(itemAt(zones, 0), instant);
    tz.getOffsetMinutesAtInstant(itemAt(zones, 0), instant);
    expect(constructed).toBe(1);

    for (const zone of zones.slice(1)) tz.getOffsetMinutesAtInstant(zone, instant);
    expect(constructed).toBe(zones.length);

    tz.getOffsetMinutesAtInstant(itemAt(zones, -1), instant);
    tz.getOffsetMinutesAtInstant(itemAt(zones, -2), instant);
    expect(constructed).toBe(zones.length);
    tz.getOffsetMinutesAtInstant(itemAt(zones, 0), instant);
    expect(constructed).toBe(zones.length + 1);
  });

  function isolatedWithCountedAbbreviations(): {
    tz: typeof import("@/utils/timezone");
    counts: { constructed: number; formatted: number };
  } {
    const counts = { constructed: 0, formatted: 0 };
    function CountingDateTimeFormat(locale?: string, options?: Intl.DateTimeFormatOptions) {
      const formatter = new RealDateTimeFormat(locale, options);
      if (options?.timeZoneName === undefined) return formatter;
      counts.constructed += 1;
      const formatToParts = formatter.formatToParts.bind(formatter);
      formatter.formatToParts = (date) => {
        counts.formatted += 1;
        return formatToParts(date);
      };
      return formatter;
    }
    (Intl as { DateTimeFormat: unknown }).DateTimeFormat =
      CountingDateTimeFormat as unknown as typeof Intl.DateTimeFormat;
    let tz!: typeof import("@/utils/timezone");
    jest.isolateModules(() => {
      tz = require("@/utils/timezone");
    });
    return { tz, counts };
  }

  it("keeps at most 32 abbreviation formatters, evicting the oldest", () => {
    const { tz, counts } = isolatedWithCountedAbbreviations();
    const zones = Intl.supportedValuesOf("timeZone").slice(0, 33);
    const instant = new Date("2026-06-20T16:00:00.000Z");

    tz.getTimeZoneAbbreviation(itemAt(zones, 0), instant);
    tz.getTimeZoneAbbreviation(itemAt(zones, 0), instant);
    expect(counts.constructed).toBe(1);

    for (const zone of zones.slice(1)) tz.getTimeZoneAbbreviation(zone, instant);
    expect(counts.constructed).toBe(zones.length);

    tz.getTimeZoneAbbreviation(itemAt(zones, -1), instant);
    tz.getTimeZoneAbbreviation(itemAt(zones, -2), instant);
    expect(counts.constructed).toBe(zones.length);
    tz.getTimeZoneAbbreviation(itemAt(zones, 0), instant);
    expect(counts.constructed).toBe(zones.length + 1);
  });

  it("keeps at most 64 meet-day zone labels, evicting the oldest", () => {
    const { tz, counts } = isolatedWithCountedAbbreviations();
    const meet = { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" };
    const days = Array.from({ length: 65 }, (_, index) =>
      new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    );

    expect(tz.meetTimeZoneLabel(meet, itemAt(days, 0))).toBe("EST");
    expect(tz.meetTimeZoneLabel(meet, itemAt(days, 0))).toBe("EST");
    expect(counts.formatted).toBe(1);

    for (const day of days.slice(1)) tz.meetTimeZoneLabel(meet, day);
    expect(counts.formatted).toBe(days.length);

    tz.meetTimeZoneLabel(meet, itemAt(days, -1));
    tz.meetTimeZoneLabel(meet, itemAt(days, -2));
    expect(counts.formatted).toBe(days.length);
    tz.meetTimeZoneLabel(meet, itemAt(days, 0));
    expect(counts.formatted).toBe(days.length + 1);
  });
});

describe("zones outside the US", () => {
  const at = (date: string, time: string, zone: string) =>
    convertZonedLocalToUTC(date, time, zone).toISOString();

  it("accepts any zone Intl knows and nothing else", () => {
    for (const zone of ["Asia/Tokyo", "Australia/Sydney", "Asia/Kolkata", "Europe/Madrid", "Pacific/Auckland", "UTC"]) {
      expect(isValidTimeZone(zone)).toBe(true);
    }
    for (const zone of ["", "  ", "Not/AZone", undefined, null, 5]) {
      expect(isValidTimeZone(zone)).toBe(false);
    }
  });

  it("converts whole- and half-hour zones east of UTC", () => {
    expect(at("2026-06-20", "9:00 AM", "Asia/Tokyo")).toBe("2026-06-20T00:00:00.000Z");
    expect(at("2026-06-20", "10:00 AM", "Asia/Kolkata")).toBe("2026-06-20T04:30:00.000Z");
    expect(at("2026-06-20", "10:00 AM", "Asia/Kathmandu")).toBe("2026-06-20T04:15:00.000Z");
    expect(at("2026-06-20", "9:00 AM", "Pacific/Kiritimati")).toBe("2026-06-19T19:00:00.000Z");
    expect(at("2026-06-20", "9:00 AM", "Europe/London")).toBe("2026-06-20T08:00:00.000Z");
  });

  it("reads a whole-minute offset at an instant with seconds", () => {
    const instant = new Date("2026-06-20T06:30:35.409Z");
    expect(getOffsetMinutesAtInstant("Asia/Kolkata", instant)).toBe(330);
    expect(getOffsetMinutesAtInstant("America/St_Johns", instant)).toBe(-150);
  });

  it("keeps southern-hemisphere daylight time the right way round", () => {
    expect(at("2026-01-15", "10:00 AM", "Australia/Sydney")).toBe("2026-01-14T23:00:00.000Z");
    expect(at("2026-07-15", "10:00 AM", "Australia/Sydney")).toBe("2026-07-15T00:00:00.000Z");
    expect(getOffsetMinutesAtInstant("Australia/Sydney", new Date("2026-01-15T00:00:00Z"))).toBe(660);
    expect(getOffsetMinutesAtInstant("Australia/Sydney", new Date("2026-07-15T00:00:00Z"))).toBe(600);
  });

  it("resolves Sydney's DST changes like New York's", () => {
    expect(at("2026-04-05", "2:30 AM", "Australia/Sydney")).toBe("2026-04-04T15:30:00.000Z");
    const missing = convertZonedLocalToUTC("2026-10-04", "2:30 AM", "Australia/Sydney");
    expect(
      missing.toLocaleString("en-US", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit" }),
    ).toBe("3:30 AM");
  });

  it("finds both offsets of a repeated hour 13 hours east of UTC", () => {
    expect(at("2026-04-05", "2:30 AM", "Pacific/Auckland")).toBe("2026-04-04T13:30:00.000Z");
    expect(at("2026-04-05", "3:30 AM", "Pacific/Auckland")).toBe("2026-04-04T15:30:00.000Z");
  });
});

describe("meetTimeZoneLabel", () => {
  const newYork = { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" };
  const chicago = { timeZoneIdentifier: "America/Chicago", abbreviation: "CST" };

  it("labels each day of a meet that spans a DST change with its own zone", () => {
    expect(meetTimeZoneLabel(newYork, "2026-10-31")).toBe("EDT");
    expect(meetTimeZoneLabel(newYork, "2026-11-01")).toBe("EST");
    expect(meetTimeZoneLabel(newYork, "2026-11-02")).toBe("EST");
    expect(meetTimeZoneLabel(chicago, "2026-03-07")).toBe("CST");
    expect(meetTimeZoneLabel(chicago, "2026-03-08")).toBe("CDT");
  });

  it("reads an ISO date-time by its date part", () => {
    expect(meetTimeZoneLabel(newYork, "2026-11-02T00:00:00")).toBe("EST");
  });

  it("labels a zone with no lettered name by its offset", () => {
    expect(
      meetTimeZoneLabel({ timeZoneIdentifier: "Asia/Tokyo", abbreviation: "GMT+9" }, "2026-06-20"),
    ).toBe("GMT+9");
  });

  it("falls back to the meet's label without a usable date or zone", () => {
    expect(meetTimeZoneLabel(newYork, "")).toBe("EDT");
    expect(meetTimeZoneLabel(newYork, undefined)).toBe("EDT");
    expect(meetTimeZoneLabel(newYork, "2026-02-30")).toBe("EDT");
    expect(meetTimeZoneLabel({ timeZoneIdentifier: "", abbreviation: "MDT" }, "2026-06-20")).toBe("MDT");
  });

  it("is blank without a meet", () => {
    expect(meetTimeZoneLabel(null, "2026-06-20")).toBe("");
    expect(meetTimeZoneLabel(undefined, "2026-06-20")).toBe("");
  });
});

describe("knownMeetZone", () => {
  const eastern = { timeZone: "America/New_York", timeZoneIdentifier: "America/New_York", abbreviation: "EDT" };

  it("is the meet's zone and label when the zone is known", () => {
    expect(knownMeetZone({ time: eastern })).toEqual({
      timeZoneIdentifier: "America/New_York",
      abbreviation: "EDT",
    });
  });

  it("leaves a meet whose zone is unknown with no zone, so its times carry no label", () => {
    const unknownZone = { time: { ...eastern, timeZone: "" }, timeZoneUnknown: true };
    expect(knownMeetZone(unknownZone)).toBeNull();
    expect(knownMeetZone({ time: eastern, timeZoneUnknown: true })).toBeNull();
    expect(meetTimeZoneLabel(knownMeetZone(unknownZone), "2026-06-20")).toBe("");
  });
});

describe("resolvedMeetTimeZone", () => {
  const time = (timeZone: string, timeZoneIdentifier: string) => ({ timeZone, timeZoneIdentifier });

  it("is the meet's zone when it is known", () => {
    expect(resolvedMeetTimeZone({ time: time("America/Los_Angeles", "America/Los_Angeles") })).toBe(
      "America/Los_Angeles",
    );
    expect(
      resolvedMeetTimeZone({ time: time("Asia/Tokyo", "Asia/Tokyo"), timeZoneUnknown: false }),
    ).toBe("Asia/Tokyo");
  });

  it("is null for the mapper's fallback, never New York", () => {
    expect(
      resolvedMeetTimeZone({ time: time("", "America/New_York"), timeZoneUnknown: true }),
    ).toBeNull();
    expect(
      resolvedMeetTimeZone({ time: time("Mars/Olympus", "America/New_York"), timeZoneUnknown: true }),
    ).toBeNull();
    expect(resolvedMeetTimeZone({ time: time(" ", "America/New_York") })).toBeNull();
  });

  it("is null with no config, no time, or an identifier Intl does not know", () => {
    expect(resolvedMeetTimeZone(null)).toBeNull();
    expect(resolvedMeetTimeZone(undefined)).toBeNull();
    expect(resolvedMeetTimeZone({})).toBeNull();
    expect(resolvedMeetTimeZone({ time: { timeZoneIdentifier: "" } })).toBeNull();
    expect(resolvedMeetTimeZone({ time: { timeZoneIdentifier: "__proto__" } })).toBeNull();
  });
});

describe("parseMeetCalendarDay", () => {
  it("reads a meet date, ignoring surrounding whitespace", () => {
    expect(parseMeetCalendarDay("2026-07-16")).toEqual({ year: 2026, month: 7, day: 16 });
    expect(parseMeetCalendarDay(" 2026-07-16\n")).toEqual({ year: 2026, month: 7, day: 16 });
  });

  it.each(["", "nope", "x2026-07-16", "2026-07-16x", "2026-07-16T00:00:00Z", "2026-13-01", "2026-00-10", "2026-04-31", "2026-04-00"])(
    "is null for %p",
    (date) => {
      expect(parseMeetCalendarDay(date)).toBeNull();
    },
  );
});

describe("formatGmtOffset", () => {
  it.each([
    [0, "GMT"],
    [60, "GMT+1"],
    [-300, "GMT-5"],
    [330, "GMT+5:30"],
    [345, "GMT+5:45"],
    [-570, "GMT-9:30"],
    [-5, "GMT-0:05"],
    [-210, "GMT-3:30"],
    [-660, "GMT-11"],
    [840, "GMT+14"],
  ])("writes %i minutes as %p", (offsetMinutes, label) => {
    expect(formatGmtOffset(offsetMinutes)).toBe(label);
  });
});

describe("getTimeZoneAbbreviation", () => {
  it("is the zone's lettered name, or its offset when it has none", () => {
    expect(getTimeZoneAbbreviation("America/New_York", new Date("2026-01-15T12:00:00Z"))).toBe("EST");
    expect(getTimeZoneAbbreviation("America/New_York", new Date("2026-07-15T12:00:00Z"))).toBe("EDT");
    expect(getTimeZoneAbbreviation("Asia/Kolkata", new Date("2026-07-15T12:00:00Z"))).toBe("GMT+5:30");
  });

  it("is Local for a zone Intl does not know", () => {
    expect(getTimeZoneAbbreviation("Mars/Olympus", new Date("2026-07-15T12:00:00Z"))).toBe("Local");
  });
});
