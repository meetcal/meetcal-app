import * as Effect from "effect/Effect";
import { attempting, promised } from "@/lib/effects";
import { promising } from "@/test-support/promising";
import {
  describeOfflineRefresh,
  offlineDownloadsRefreshed,
  REFRESH_FAILURES_LISTED,
} from "@/lib/database/offline-refresh";
import { captureClearEpoch, withMeetClear } from "@/lib/database/offline-clears";
import { SUBSCRIPTION_UNCHECKED_MESSAGE, SubscriptionUnchecked } from "@/lib/subscription-unchecked";

const refreshOfflineDownloads = promising(offlineDownloadsRefreshed);
const mockIsNetworkAvailable = jest.fn<Promise<boolean>, []>(async () => true);
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: () => mockIsNetworkAvailable(),
}));

const mockPrefetchMeetData = jest.fn(async (_meet: string, _options?: unknown) => {});
jest.mock("@/lib/database/meet-manager", () => ({
  fullMeetPrefetched: jest.requireActual<typeof import("@/test-support/mocked-downloads")>("@/test-support/mocked-downloads").mockedPrefetch((meet, options) => mockPrefetchMeetData(meet, options)),
}));

let mockRecordingBug: Error | null = null;
const mockMark = jest.fn(async (..._args: unknown[]) => {});
jest.mock("@/lib/database/meet-downloads-registry", () => ({
  readableDownloadedMeetIds: jest.requireActual<typeof import("@/lib/database/meet-downloads-registry")>("@/lib/database/meet-downloads-registry").readableDownloadedMeetIds,
  downloadRecorded: (...args: unknown[]) => {
    if (mockRecordingBug) return jest.requireActual<typeof import("effect/Effect")>("effect/Effect").die(mockRecordingBug);
    return jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockMark(...args));
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockRecordingBug = null;
  mockIsNetworkAvailable.mockReset();
  mockIsNetworkAvailable.mockResolvedValue(true);
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("refreshOfflineDownloads", () => {
  it("runs items one at a time, then meets, and records each outcome", async () => {
    const order: string[] = [];
    let active = 0;
    let peak = 0;
    const step = (name: string, fail = false) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      order.push(name);
      await Promise.resolve();
      active -= 1;
      if (fail) throw new Error(`${name} failed`);
    };
    mockPrefetchMeetData.mockImplementation(async (meet) => step(meet, meet === "Meet B")());

    const result = await refreshOfflineDownloads(
      [
        { id: "standards", title: "Standards", download: attempting(step("Standards")) },
        { id: "records", title: "Records", download: attempting(step("Records", true)) },
      ],
      [{ name: "Meet A", endDate: "2099-06-22" }, { name: "Meet B" }],
      captureClearEpoch(),
    );

    expect(order).toEqual(["Standards", "Records", "Meet A", "Meet B"]);
    expect(peak).toBe(1);
    expect(result).toEqual({
      status: "done",
      refreshed: ["Standards", "Meet A"],
      failed: ["Records", "Meet B"],
      connectionLost: false,
      subscriptionUnchecked: false,
    });
    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Meet A", { forceHistoryRefresh: true });
    expect(mockMark.mock.calls).toEqual([["Meet A", "2099-06-22"]]);
  });

  it("logs what went wrong with a download", async () => {
    const error = new Error("down");
    await refreshOfflineDownloads([{ id: "a", title: "A", download: Effect.fail(error) }], [], captureClearEpoch());

    const [message, details] = jest.mocked(console.error).mock.calls[0]!;
    expect(message).toBe("Offline refresh item failed:");
    expect(details.item).toBe("A");
    expect(details.error).toBe(error);
  });

  it("goes on to the next download when one hits a bug", async () => {
    mockPrefetchMeetData.mockImplementation(async () => {});
    mockRecordingBug = new TypeError("not a function");

    const result = await refreshOfflineDownloads([], [{ name: "Meet A" }, { name: "Meet B" }], captureClearEpoch());

    expect(result).toEqual({ status: "done", refreshed: [], failed: ["Meet A", "Meet B"], connectionLost: false, subscriptionUnchecked: false });
    expect(console.error).toHaveBeenCalledWith(expect.any(String), { item: "Meet A", error: mockRecordingBug });
  });

  it("leaves out a meet removed after the refresh was asked for", async () => {
    const requestedAt = captureClearEpoch();
    await promised(withMeetClear("Meet A", Effect.void));

    await expect(refreshOfflineDownloads([], [{ name: "Meet A" }, { name: "Meet C" }], requestedAt)).resolves.toEqual({
      status: "done",
      refreshed: ["Meet C"],
      failed: [],
      connectionLost: false,
      subscriptionUnchecked: false,
    });
    expect(mockMark.mock.calls).toEqual([["Meet C", undefined]]);
  });

  it("remembers that a subscription could not be checked when a later download fails for another reason", async () => {
    const result = await refreshOfflineDownloads(
      [
        { id: "a", title: "A", download: Effect.fail(new SubscriptionUnchecked()) },
        { id: "b", title: "B", download: Effect.fail(new Error("disk")) },
      ],
      [],
      captureClearEpoch(),
    );

    expect(result).toMatchObject({ failed: ["A", "B"], connectionLost: false, subscriptionUnchecked: true });
  });

  it("does nothing offline", async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    const download = jest.fn(async () => {});

    await expect(
      refreshOfflineDownloads([{ id: "a", title: "A", download: attempting(download) }], [{ name: "Meet A" }], captureClearEpoch()),
    ).resolves.toEqual({ status: "offline" });
    expect(download).not.toHaveBeenCalled();
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
  });

  it("skips the rest once the connection is gone instead of timing each one out", async () => {
    mockIsNetworkAvailable.mockResolvedValueOnce(true).mockResolvedValue(false);
    const second = jest.fn(async () => {});

    const result = await refreshOfflineDownloads(
      [
        { id: "a", title: "A", download: Effect.fail(new Error("Network request failed")) },
        { id: "b", title: "B", download: attempting(second) },
      ],
      [{ name: "Meet A" }],
      captureClearEpoch(),
    );

    expect(second).not.toHaveBeenCalled();
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: "done",
      refreshed: [],
      failed: ["A", "B", "Meet A"],
      connectionLost: true,
      subscriptionUnchecked: false,
    });
  });
});

describe("describeOfflineRefresh", () => {
  const done = (refreshed: string[], failed: string[], connectionLost = false, subscriptionUnchecked = false) =>
    describeOfflineRefresh({ status: "done", refreshed, failed, connectionLost, subscriptionUnchecked });

  it("says complete only when everything refreshed", () => {
    expect(done(["A"], []).title).toBe("Refresh Complete");
    expect(done(["A"], ["B"]).title).toBe("Refresh Incomplete");
    expect(done([], ["B"]).title).toBe("Refresh Failed");
    expect(done([], []).title).toBe("Nothing to Refresh");
    expect(describeOfflineRefresh({ status: "offline" }).title).toBe("You're Offline");
  });

  it("blames the connection only when the subscription check was not what failed", () => {
    expect(done([], ["B"]).message).toContain("Check your connection and available storage");
    for (const { message } of [done([], ["B"], false, true), done(["A"], ["B"], false, true)]) {
      expect(message).toContain("Couldn't refresh B.");
      expect(message).toContain(SUBSCRIPTION_UNCHECKED_MESSAGE);
      expect(message).not.toMatch(/connection/i);
    }
    expect(done([], ["B"], true, true).message).toContain("The connection was lost.");
  });

  it("names one failure, several, and caps a long list", () => {
    expect(done(["A"], ["B"]).message).toBe(
      "Couldn't refresh B. Some offline data may be incomplete.",
    );
    expect(done(["A"], ["B", "C"]).message).toContain("B, C. Some offline data may be incomplete.");

    const many = Array.from({ length: REFRESH_FAILURES_LISTED + 2 }, (_, i) => `M${i}`);
    const message = done([], many, true).message;
    expect(message.startsWith("The connection was lost.")).toBe(true);
    expect(message).toContain(`M${REFRESH_FAILURES_LISTED - 1} and 2 more`);
    expect(message).not.toContain(`M${REFRESH_FAILURES_LISTED},`);
  });
});
