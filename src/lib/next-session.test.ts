import type { SavedSession } from "@/lib/saved-sessions-store";
import { selectNextSession, STARTED_GRACE_MS } from "@/lib/next-session";
import { Meet } from "@/data/types/meet";
import { mapApiMeet } from "@/lib/api/api-meet-mappers";

const MEET_NAME = "Test Meet";

function makeMeet(overrides: Partial<Meet> = {}): Meet {
  return {
    id: "1",
    name: MEET_NAME,
    venue: {
      name: "Venue",
      address: { street: "1 St", city: "City", state: "ST", zip: "00000" },
    },
    time: {
      timeZone: "Eastern",
      timeZoneIdentifier: "America/New_York",
      abbreviation: "EDT",
      utcOffset: 4,
    },
    dates: { start: "2026-07-16", end: "2026-07-16" },
    status: "ongoing",
    ...overrides,
  };
}

function makeSession(overrides: Partial<SavedSession> = {}): SavedSession {
  return {
    id: "s1",
    meet: MEET_NAME,
    sessionNumber: 1,
    platform: "Red",
    weightClass: "89kg",
    startTime: "3:00 PM",
    weighInTime: "1:00 PM",
    date: "2026-07-16",
    ...overrides,
  };
}

describe("selectNextSession", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("returns null when the meet is not today/ongoing", () => {
    const meet = makeMeet({
      status: "upcoming",
      dates: { start: "2026-07-01", end: "2026-07-02" },
    });
    const sessions = [makeSession()];
    const now = new Date("2026-07-16T18:00:00Z");
    jest.useFakeTimers();
    jest.setSystemTime(now);
    expect(selectNextSession(sessions, MEET_NAME, meet, now)).toBeNull();
  });

  it("returns null when selectedMeet or meetDetails is missing", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    expect(selectNextSession([makeSession()], null, makeMeet(), now)).toBeNull();
    expect(selectNextSession([makeSession()], MEET_NAME, null, now)).toBeNull();
  });

  it("picks the soonest upcoming session for an ongoing meet", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const early = makeSession({ id: "early", startTime: "3:00 PM" });
    const late = makeSession({ id: "late", startTime: "5:00 PM" });
    const result = selectNextSession([late, early], MEET_NAME, makeMeet(), now);
    expect(result?.session.id).toBe("early");
  });

  it("keeps a session that started 20 minutes ago (inside the grace window)", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const session = makeSession({ id: "recent", startTime: "1:40 PM" });
    const result = selectNextSession([session], MEET_NAME, makeMeet(), now);
    expect(result?.session.id).toBe("recent");
    expect(result?.startMs).toBe(new Date("2026-07-16T17:40:00Z").getTime());
  });

  it("skips a session that started 45 minutes ago (past the grace window)", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const session = makeSession({ id: "stale", startTime: "1:15 PM" });
    expect(selectNextSession([session], MEET_NAME, makeMeet(), now)).toBeNull();
  });

  it("skips sessions missing startTime or date and sessions for other meets", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const noStart = makeSession({ id: "noStart", startTime: "" });
    const noDate = makeSession({ id: "noDate", date: "" });
    const otherMeet = makeSession({ id: "other", meet: "Different Meet" });
    expect(
      selectNextSession([noStart, noDate, otherMeet], MEET_NAME, makeMeet(), now),
    ).toBeNull();
  });

  it("treats the meet as today using its timezone even when the UTC date differs (tz behind UTC)", () => {
    const now = new Date("2026-07-16T05:00:00Z");
    jest.useFakeTimers();
    jest.setSystemTime(now);
    const meet = makeMeet({
      status: "upcoming",
      time: {
        timeZone: "Hawaii",
        timeZoneIdentifier: "Pacific/Honolulu" as Meet["time"]["timeZoneIdentifier"],
        abbreviation: "HST",
        utcOffset: 10,
      },
      dates: { start: "2026-07-15", end: "2026-07-15" },
    });
    const session = makeSession({
      id: "hst",
      date: "2026-07-15",
      startTime: "8:00 PM",
    });
    const result = selectNextSession([session], MEET_NAME, meet, now);
    expect(result?.session.id).toBe("hst");
    expect(result?.startMs).toBe(new Date("2026-07-16T06:00:00Z").getTime());
  });

  it("treats the meet as today using its timezone when the tz is ahead of UTC", () => {
    const now = new Date("2026-07-16T20:00:00Z");
    jest.useFakeTimers();
    jest.setSystemTime(now);
    const meet = makeMeet({
      status: "upcoming",
      time: {
        timeZone: "Japan",
        timeZoneIdentifier: "Asia/Tokyo" as Meet["time"]["timeZoneIdentifier"],
        abbreviation: "JST",
        utcOffset: -9,
      },
      dates: { start: "2026-07-17", end: "2026-07-17" },
    });
    const session = makeSession({
      id: "jst",
      date: "2026-07-17",
      startTime: "6:00 AM",
    });
    const result = selectNextSession([session], MEET_NAME, meet, now);
    expect(result?.session.id).toBe("jst");
    expect(result?.startMs).toBe(new Date("2026-07-16T21:00:00Z").getTime());
  });
});

describe("selectNextSession boundaries", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const upcomingTwoDayMeet = () =>
    makeMeet({ status: "upcoming", dates: { start: "2026-07-15", end: "2026-07-16" } });

  it("decides 'is the meet today' from the `now` it is given, not the wall clock", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2031-01-01T12:00:00Z"));
    const now = new Date("2026-07-16T18:00:00Z");
    const result = selectNextSession(
      [makeSession({ id: "today", startTime: "3:00 PM" })],
      MEET_NAME,
      upcomingTwoDayMeet(),
      now,
    );
    expect(result?.session.id).toBe("today");

    jest.setSystemTime(now);
    expect(
      selectNextSession(
        [makeSession({ date: "2026-07-17", startTime: "3:00 PM" })],
        MEET_NAME,
        upcomingTwoDayMeet(),
        new Date("2026-07-17T18:00:00Z"),
      ),
    ).toBeNull();
  });

  it("reads the meet's first and last day at the meet-zone midnight", () => {
    const meet = upcomingTwoDayMeet();
    const lateSession = makeSession({ date: "2026-07-17", startTime: "11:00 AM" });
    const firstDaySession = makeSession({ date: "2026-07-15", startTime: "11:00 AM" });
    expect(
      selectNextSession([lateSession], MEET_NAME, meet, new Date("2026-07-17T03:59:00Z")),
    ).not.toBeNull();
    expect(
      selectNextSession([lateSession], MEET_NAME, meet, new Date("2026-07-17T04:00:00Z")),
    ).toBeNull();
    expect(
      selectNextSession([firstDaySession], MEET_NAME, meet, new Date("2026-07-15T04:00:00Z")),
    ).not.toBeNull();
    expect(
      selectNextSession([firstDaySession], MEET_NAME, meet, new Date("2026-07-15T03:59:00Z")),
    ).toBeNull();
  });

  it("drops a session exactly at the end of the grace window and keeps it 1 ms before", () => {
    const start = new Date("2026-07-16T17:40:00Z");
    const session = makeSession({ id: "edge", startTime: "1:40 PM" });
    expect(
      selectNextSession(
        [session],
        MEET_NAME,
        makeMeet(),
        new Date(start.getTime() + STARTED_GRACE_MS),
      ),
    ).toBeNull();
    expect(
      selectNextSession(
        [session],
        MEET_NAME,
        makeMeet(),
        new Date(start.getTime() + STARTED_GRACE_MS - 1),
      )?.session.id,
    ).toBe("edge");
  });

  it("breaks a start-time tie by list order, so the card does not flip between renders", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const red = makeSession({ id: "red", platform: "Red", startTime: "3:00 PM" });
    const blue = makeSession({ id: "blue", platform: "Blue", startTime: "15:00" });
    expect(selectNextSession([red, blue], MEET_NAME, makeMeet(), now)?.session.id).toBe("red");
    expect(selectNextSession([blue, red], MEET_NAME, makeMeet(), now)?.session.id).toBe("blue");
  });

  it("skips a session whose date or time cannot be converted and keeps looking", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const impossibleDate = makeSession({ id: "bad-date", date: "2026-02-30", startTime: "2:30 PM" });
    const badClock = makeSession({ id: "bad-clock", startTime: "25:99" });
    const good = makeSession({ id: "good", startTime: "5:00 PM" });
    expect(
      selectNextSession([impossibleDate, badClock, good], MEET_NAME, makeMeet(), now)?.session.id,
    ).toBe("good");
  });

  it("returns null when the meet has no time zone rather than using the device zone", () => {
    const meet = makeMeet();
    meet.time = { ...meet.time, timeZoneIdentifier: "" as Meet["time"]["timeZoneIdentifier"] };
    expect(
      selectNextSession([makeSession()], MEET_NAME, meet, new Date("2026-07-16T18:00:00Z")),
    ).toBeNull();
  });

  it("shows no countdown for a meet whose zone is unknown instead of counting down in Eastern time", () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    const meet = mapApiMeet({
      name: "M",
      start_date: "2026-06-20",
      end_date: "2026-06-21",
      time_zone: "",
      status: "ongoing",
    });
    warnSpy.mockRestore();
    const session = makeSession({
      id: "M-3-Red",
      meet: "M",
      sessionNumber: 3,
      weightClass: "",
      startTime: "10:00 AM",
      weighInTime: "8:00 AM",
      date: "2026-06-20",
    });
    expect(selectNextSession([session], "M", meet, new Date("2026-06-20T12:00:00Z"))).toBeNull();
  });

  it("shows no countdown for an empty selected meet name, even when a session carries the same empty name", () => {
    const now = new Date("2026-07-16T18:00:00Z");
    const unnamed = makeSession({ meet: "" });
    expect(selectNextSession([unnamed], "", makeMeet({ name: "" }), now)).toBeNull();
  });

  it.each([
    ["no first day", { start: "", end: "2026-07-16" }],
    ["no last day", { start: "2026-07-16", end: "" }],
  ])("treats an upcoming meet with %s as not today", (_label, dates) => {
    const meet = makeMeet({ status: "upcoming", dates });
    expect(selectNextSession([makeSession()], MEET_NAME, meet, new Date("2026-07-16T18:00:00Z"))).toBeNull();
  });

  it("treats an upcoming meet with no dates as not today", () => {
    const meet = makeMeet({ status: "upcoming" });
    delete (meet as Partial<Meet>).dates;
    expect(selectNextSession([makeSession()], MEET_NAME, meet, new Date("2026-07-16T18:00:00Z"))).toBeNull();
  });
});
