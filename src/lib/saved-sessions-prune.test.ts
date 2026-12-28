import * as Effect from "effect/Effect";
import { clearMeetConfigCache } from "@/data/meets/config";
import { mockFetchUserPreferences } from "@/test-support/mocked-user-preferences";
import { findExpiredSessionIds, pruneStartedSessions } from "@/test-support/promised-prune";
import { mockFetchMeetByName } from "@/test-support/mocked-known-meet";
import { promised } from "@/test-support/promising";
import { expiredSessionIds } from "@/lib/saved-sessions-prune";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { UNUSABLE_SESSION_STARTS } from "@/test-support/unusable-session-starts";

jest.mock("@/lib/database/meets-fetch", () => jest.requireActual<typeof import("@/test-support/mocked-known-meet")>("@/test-support/mocked-known-meet").mockedKnownMeet);

let mockServerClock: () => { skewMs: number; sampledAt: number } | null = () => ({
  skewMs: 0,
  sampledAt: Date.now(),
});
jest.mock("@/lib/api/user-preferences-api", () => jest.requireActual<typeof import("@/test-support/mocked-user-preferences")>("@/test-support/mocked-user-preferences").mockedUserPreferencesApi);
jest.mock("@/lib/api/server-clock", () => ({
  serverClockRefreshed: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").sync(() => mockServerClock()),
  MAX_PLAUSIBLE_CLOCK_SKEW_MS: 15 * 60 * 1000,
}));


const NOW = new Date("2099-06-20T12:00:00.000Z");

const session = (id: string, startTime: string, meet = "Meet A"): SavedSession => ({
  id,
  meet: meet as never,
  sessionNumber: 1,
  platform: "Red",
  weightClass: "",
  startTime,
  weighInTime: "",
  date: "2099-06-20",
});

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub })}.sig`;
}

beforeEach(() => {
  jest.clearAllMocks();
  clearMeetConfigCache();
  mockServerClock = () => ({ skewMs: 0, sampledAt: Date.now() });
  mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
  mockFetchMeetByName.mockResolvedValue({
    time: { timeZoneIdentifier: "America/New_York" },
  } as never);
});

describe("findExpiredSessionIds", () => {
  it("looks nothing up for a session with no saved time when there is no schedule to read", async () => {
    await expect(findExpiredSessionIds([session("untimed", "")], NOW)).resolves.toEqual([]);
    expect(mockFetchMeetByName).not.toHaveBeenCalled();
  });

  it("returns sessions at least two hours past their start", async () => {
    const ids = await findExpiredSessionIds(
      [
        session("old", "5:00 AM"),
        session("edge", "6:00 AM"),
        session("recent", "7:00 AM"),
      ],
      NOW,
    );
    expect(ids).toEqual(["old", "edge"]);
  });

  it.each(UNUSABLE_SESSION_STARTS)("keeps a session with %s", async (_name, overrides, timeZone) => {
    mockFetchMeetByName.mockResolvedValue({ time: { timeZoneIdentifier: timeZone } } as never);
    const past = { ...session("a", "10:00 AM"), date: "2099-02-01" };
    expect(await findExpiredSessionIds([past], NOW)).toEqual(timeZone === "America/New_York" ? ["a"] : []);
    expect(await findExpiredSessionIds([{ ...past, ...overrides }], NOW)).toEqual([]);
  });

  it("looks each meet's time zone up once and keeps a meet's rows when its zone cannot be resolved", async () => {
    mockFetchMeetByName.mockRejectedValueOnce(new Error("offline"));
    const ids = await findExpiredSessionIds(
      [
        session("a1", "4:00 AM", "Meet A"),
        session("a2", "4:00 AM", "Meet A"),
        session("b1", "4:00 AM", "Meet B"),
      ],
      NOW,
    );
    expect(ids).toEqual(["b1"]);
    expect(mockFetchMeetByName).toHaveBeenCalledTimes(2);
  });

  it("deletes nothing for a meet whose zone the API left blank", async () => {
    mockFetchMeetByName.mockResolvedValue({
      time: { timeZone: "", timeZoneIdentifier: "America/New_York" },
      timeZoneUnknown: true,
    } as never);
    const ids = await findExpiredSessionIds(
      [session("a1", "4:00 AM"), session("a2", "5:00 AM")],
      NOW,
    );
    expect(ids).toEqual([]);
  });

  it("deletes nothing for a blank zone even without the flag (a meet cached before it)", async () => {
    mockFetchMeetByName.mockResolvedValue({
      time: { timeZone: "  ", timeZoneIdentifier: "America/New_York" },
    } as never);
    const ids = await findExpiredSessionIds([session("a1", "4:00 AM")], NOW);
    expect(ids).toEqual([]);
  });

  it("keeps a meet's rows when its config has no time at all", async () => {
    mockFetchMeetByName.mockResolvedValueOnce({ name: "Meet A" } as never);
    await expect(findExpiredSessionIds([session("a1", "4:00 AM")], NOW)).resolves.toEqual([]);
  });

  it("keeps a meet's rows when its config has no time zone", async () => {
    mockFetchMeetByName.mockResolvedValueOnce({ time: { timeZoneIdentifier: "" } } as never);
    const ids = await findExpiredSessionIds(
      [session("a1", "4:00 AM", "Meet A")],
      NOW,
    );
    expect(ids).toEqual([]);
  });
});

describe("pruneStartedSessions", () => {
  const expired = { ...session("old", "4:00 AM"), date: "2000-01-01" };

  function deps(overrides: Partial<Parameters<typeof pruneStartedSessions>[0]> = {}) {
    return {
      clerkUserId: "user_1",
      isSubscribed: (): boolean | null => true,
      isActive: (userId: string) => userId === "user_1",
      getToken: async () => jwtFor("user_1"),
      readStoredSessions: async () => [expired],
      removeSession: jest.fn(async () => true),
      ...overrides,
    };
  }

  it("removes nothing for a lapsed or unknown subscription, though the preference is on", async () => {
    for (const isSubscribed of [false, null]) {
      const d = deps({ isSubscribed: () => isSubscribed });
      await pruneStartedSessions(d);
      expect(d.removeSession).not.toHaveBeenCalled();
    }
    expect(mockFetchUserPreferences).not.toHaveBeenCalled();
  });

  it("stops removing once the subscription lapses mid-prune", async () => {
    let subscribed = true;
    const d = deps({
      isSubscribed: () => subscribed,
      readStoredSessions: async () => [expired, { ...expired, id: "old-2" }],
      removeSession: jest.fn(async () => {
        subscribed = false;
        return true;
      }),
    });
    await pruneStartedSessions(d);
    expect(d.removeSession).toHaveBeenCalledTimes(1);
  });

  it("stops removing once the account leaves mid-prune", async () => {
    let active = true;
    const d = deps({
      isActive: () => active,
      readStoredSessions: async () => [expired, { ...expired, id: "old-2" }],
      removeSession: jest.fn(async () => {
        active = false;
        return true;
      }),
    });
    await pruneStartedSessions(d);
    expect(d.removeSession).toHaveBeenCalledTimes(1);
  });

  it("fails when the saved sessions cannot be read", async () => {
    const d = deps({ readStoredSessions: async () => { throw new Error("disk"); } });
    await expect(pruneStartedSessions(d)).rejects.toThrow("disk");
  });

  it("does nothing when the preference is off", async () => {
    mockFetchUserPreferences.mockResolvedValueOnce({ auto_unsave_started_sessions: false } as never);
    const d = deps();
    await pruneStartedSessions(d);
    expect(d.removeSession).not.toHaveBeenCalled();
  });

  it("does nothing without a verified user or with another user's token", async () => {
    const noUser = deps({ clerkUserId: null });
    await pruneStartedSessions(noUser);
    const otherToken = deps({ getToken: async () => jwtFor("user_2") });
    await pruneStartedSessions(otherToken);
    expect(mockFetchUserPreferences).not.toHaveBeenCalled();
    expect(noUser.removeSession).not.toHaveBeenCalled();
    expect(otherToken.removeSession).not.toHaveBeenCalled();
  });

  it("skips pruning when the preferences cannot be read", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("offline");
    mockFetchUserPreferences.mockRejectedValueOnce(failure);
    const d = deps();
    await expect(pruneStartedSessions(d)).resolves.toBeUndefined();
    expect(d.removeSession).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith("pruneStartedSessions: failed to fetch preferences", failure);
    errorSpy.mockRestore();
  });

  it("skips pruning when Clerk throws", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const d = deps({ getToken: async () => { throw new Error("clerk"); } });
    await pruneStartedSessions(d);
    expect(d.removeSession).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe("on the server's clock", () => {
    const HOUR_MS = 60 * 60 * 1000;
    const recent = session("recent", "6:30 AM");

    afterEach(() => {
      jest.useRealTimers();
    });

    it("removes nothing when the device clock runs three hours ahead of the server", async () => {
      jest.useFakeTimers();
      const serverNow = Date.parse("2099-06-20T12:00:00.000Z");
      jest.setSystemTime(serverNow + 3 * HOUR_MS);
      mockServerClock = () => ({ skewMs: -3 * HOUR_MS, sampledAt: Date.now() });
      const d = deps({ readStoredSessions: async () => [recent, expired] });

      await pruneStartedSessions(d);

      expect(d.removeSession).not.toHaveBeenCalled();
    });

    it("removes started sessions when the Date header matches the device", async () => {
      jest.useFakeTimers();
      const serverNow = Date.parse("2099-06-20T12:00:00.000Z");
      jest.setSystemTime(serverNow);
      mockServerClock = () => ({ skewMs: 0, sampledAt: Date.now() });
      const d = deps({ readStoredSessions: async () => [recent, expired] });

      await pruneStartedSessions(d);

      expect(d.removeSession).toHaveBeenCalledTimes(1);
      expect(d.removeSession).toHaveBeenCalledWith("old");
    });

    it("judges the window on the corrected clock for a small skew", async () => {
      jest.useFakeTimers();
      const serverNow = Date.parse("2099-06-20T12:00:00.000Z");
      jest.setSystemTime(serverNow + 10 * 60 * 1000);
      mockServerClock = () => ({ skewMs: -10 * 60 * 1000, sampledAt: Date.now() });
      const edge = session("edge", "6:05 AM");
      const d = deps({ readStoredSessions: async () => [edge, expired] });

      await pruneStartedSessions(d);

      expect(d.removeSession).toHaveBeenCalledTimes(1);
      expect(d.removeSession).toHaveBeenCalledWith("old");
    });

    it("skips without a server clock sample, or with a stale one", async () => {
      mockServerClock = () => null;
      const none = deps();
      await pruneStartedSessions(none);
      expect(none.removeSession).not.toHaveBeenCalled();

      mockServerClock = () => ({ skewMs: 0, sampledAt: Date.now() - 60_000 });
      const stale = deps();
      await pruneStartedSessions(stale);
      expect(stale.removeSession).not.toHaveBeenCalled();
    });
  });

  it("stops once the user is no longer active", async () => {
    let active = true;
    const d = deps({
      isActive: () => active,
      readStoredSessions: async () => {
        active = false;
        return [expired];
      },
    });
    await pruneStartedSessions(d);
    expect(d.removeSession).not.toHaveBeenCalled();
  });
});

describe("findExpiredSessionIds with the current schedule", () => {
  let warnSpy: jest.SpyInstance;
  beforeEach(() => {
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  const scheduleAt = (startTime: string) =>
    [
      {
        date: "June 20, 2099",
        fullDate: "2099-06-20",
        sessions: [
          {
            id: "s1",
            number: 1,
            startTime,
            weighInTime: "",
            platforms: [{ platform: "Red", weightClass: "", platformStartTime: startTime }],
          },
        ],
      },
    ] as never;

  it("keeps a session the schedule moved later, though its saved time has passed", async () => {
    const ids = await findExpiredSessionIds(
      [session("moved", "5:00 AM")],
      NOW,
      async () => scheduleAt("10:00 AM"),
    );
    expect(ids).toEqual([]);
  });

  it("waits for the later of the two when the schedule moved it earlier", async () => {
    const ids = await findExpiredSessionIds(
      [session("earlier", "7:00 AM")],
      NOW,
      async () => scheduleAt("4:00 AM"),
    );
    expect(ids).toEqual([]);
  });

  it("still prunes when both times are past the window, reading each meet's schedule once", async () => {
    const readSchedule = jest.fn(async () => scheduleAt("4:00 AM"));
    const ids = await findExpiredSessionIds(
      [
        session("a", "5:00 AM"),
        { ...session("b", "5:00 AM"), sessionNumber: 2 },
      ],
      NOW,
      readSchedule,
    );
    expect(ids).toEqual(["a", "b"]);
    expect(readSchedule).toHaveBeenCalledTimes(1);
  });

  it("judges a row saved before its time was known by the schedule's start", async () => {
    const ids = await findExpiredSessionIds(
      [
        { ...session("untimed-past", ""), date: "" },
        { ...session("untimed-later", ""), date: "", sessionNumber: 2 },
      ],
      NOW,
      async () =>
        [
          {
            date: "June 20, 2099",
            fullDate: "2099-06-20",
            sessions: [
              {
                id: "s1",
                number: 1,
                startTime: "5:00 AM",
                weighInTime: "",
                platforms: [{ platform: "Red", weightClass: "" }],
              },
              {
                id: "s2",
                number: 2,
                startTime: "7:00 AM",
                weighInTime: "",
                platforms: [{ platform: "Red", weightClass: "" }],
              },
            ],
          },
        ] as never,
    );
    expect(ids).toEqual(["untimed-past"]);
  });

  it("keeps a row with no saved time when the schedule has none either", async () => {
    const ids = await findExpiredSessionIds(
      [{ ...session("untimed", ""), date: "" }],
      NOW,
      async () => [],
    );
    expect(ids).toEqual([]);
  });

  it("falls back to the saved time when the schedule cannot be read", async () => {
    const ids = await findExpiredSessionIds(
      [session("a", "5:00 AM")],
      NOW,
      async () => {
        throw new Error("storage");
      },
    );
    expect(ids).toEqual(["a"]);
  });

  it("falls back to the saved time when reading the schedule breaks", async () => {
    const readSchedule = () => Effect.sync(() => { throw new TypeError("not a function"); });
    await expect(promised(expiredSessionIds([session("a", "5:00 AM")], NOW, readSchedule))).resolves.toEqual(["a"]);
  });
});
