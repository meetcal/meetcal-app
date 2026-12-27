import { clearMeetConfigCache } from "@/data/meets/config";
import { mockFetchMeetByName } from "@/test-support/mocked-known-meet";
import { resetServerClockForTests } from "@/lib/api/server-clock";
import type { ApiCall } from "@/lib/api/transport";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import { pruneStartedSessions } from "@/test-support/promised-prune";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { fetchApiMeets } from "@/test-support/promised";

jest.mock("@/lib/database/meets-fetch", () => jest.requireActual<typeof import("@/test-support/mocked-known-meet")>("@/test-support/mocked-known-meet").mockedKnownMeet);

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub })}.sig`;
}

const expired: SavedSession = {
  id: "old",
  meet: "Meet A" as never,
  sessionNumber: 1,
  platform: "Red",
  weightClass: "",
  startTime: "8:00 AM",
  weighInTime: "",
  date: "2000-01-01",
};

describe("pruneStartedSessions with the real server clock", () => {
  const calls: string[] = [];

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2099-06-20T12:00:00.000Z") });
    resetServerClockForTests();
    calls.length = 0;
    clearMeetConfigCache();
    mockFetchMeetByName.mockResolvedValue({ time: { timeZoneIdentifier: "America/New_York" } } as never);
    setApiTransportForTests(async (call: ApiCall) => {
      calls.push(call.kind === "clock" ? "clock" : call.fn);
      if (call.kind === "clock") return Date.now();
      if (call.fn === "users:preferences") return { auto_unsave_started_sessions: true };
      if (call.fn === "meets:list") return { etag: '"m"', json: "[]" };
      throw new Error(`unexpected ${call.fn}`);
    });
  });

  afterEach(() => {
    setApiTransportForTests(null);
    jest.useRealTimers();
  });

  it("samples the clock for the prune even when an earlier request already did", async () => {
    await fetchApiMeets();
    jest.setSystemTime(Date.now() + 60_000);
    const removeSession = jest.fn(async () => true);
    await pruneStartedSessions({
      clerkUserId: "user_1",
      isSubscribed: () => true,
      isActive: () => true,
      getToken: async () => jwtFor("user_1"),
      readStoredSessions: async () => [expired],
      removeSession,
    });
    expect(removeSession).toHaveBeenCalledWith("old");
    expect(calls.filter((fn) => fn === "clock")).toHaveLength(2);
  });
});
