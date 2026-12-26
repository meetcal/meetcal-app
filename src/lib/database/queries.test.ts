import { deferred } from "@/test-support/async";
import { fetchAthletesWithSession } from "@/test-support/promised";

const mockSessionRoster = jest.fn();
const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);

jest.mock("@/lib/api/meets-api", () => ({
  sessionRoster: (...args: unknown[]) => mockAttempted(async () => mockSessionRoster(...args)),
}));

jest.mock("@/config/dev-mock-meet", () => ({
  isMockedMeet: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").succeed(false),
  getMockSchedule: jest.fn(() => []),
  getMockAthletesWithSession: jest.fn(() => []),
}));

const tick = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

describe("fetchAthletesWithSession", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("says which session failed, and fails with the request's error", async () => {
    const down = new Error("sessions down");
    mockSessionRoster.mockRejectedValue(down);

    await expect(fetchAthletesWithSession("Test Meet", 1, "Red")).rejects.toBe(down);
    expect(console.error).toHaveBeenCalledWith("Error fetching the athletes of session 1 Red of Test Meet:", down);
  });

  it("asks again after a request has failed", async () => {
    mockSessionRoster.mockRejectedValueOnce(new Error("sessions down")).mockResolvedValueOnce([]);

    await expect(fetchAthletesWithSession("Test Meet", 1, "Red")).rejects.toThrow("sessions down");
    await expect(fetchAthletesWithSession("Test Meet", 1, "Red")).resolves.toEqual([]);
  });

  it("dedupes in-flight requests per meet/session/platform", async () => {
    const pending = deferred<unknown[]>();
    mockSessionRoster.mockReturnValueOnce(pending.promise);
    mockSessionRoster.mockResolvedValue([]);

    const a = fetchAthletesWithSession("Test Meet", 1, "Red");
    const b = fetchAthletesWithSession("Test Meet", 1, "Red");
    const otherSession = fetchAthletesWithSession("Test Meet", 2, "Red");
    const otherPlatform = fetchAthletesWithSession("Test Meet", 1, "Blue");
    const otherMeet = fetchAthletesWithSession("Other Meet", 1, "Red");
    await tick();
    expect(mockSessionRoster).toHaveBeenCalledTimes(4);

    pending.resolve([{ name: "Athlete A" }]);
    await expect(a).resolves.toEqual([{ name: "Athlete A" }]);
    await expect(b).resolves.toEqual([{ name: "Athlete A" }]);
    await expect(Promise.all([otherSession, otherPlatform, otherMeet])).resolves.toEqual([[], [], []]);
  });
});
