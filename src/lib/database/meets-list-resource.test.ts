import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { MeetCalApiTimeoutError } from "@/lib/api/meetcal-api";
import { MEETS_LIST_CACHE_KEY } from "@/lib/database/meets-list-cache";
import { meetsListResource } from "@/lib/database/meets-list-resource";
import { isOfflineError } from "@/lib/database/tagged-read";
import { clearExpiredDownloadedMeets, clearMeetData, getCachedMeets, getExplicitMeetDownloadEntries, markMeetExplicitlyDownloaded, savePackageEtag, setCachedMeets } from "@/test-support/promised";
import { PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { deferred, until } from "@/test-support/async";
import { failNextWriteOf } from "@/test-support/stored";
import { storeSchedule } from "@/test-support/stored-schedule";
import type { Meet } from "@/data/types/meet";
import { promised } from "@/test-support/promising";

const mockFetchApiMeets = jest.fn<Promise<Meet[]>, []>();
const mockBuildRequest = jest.fn();
let mockNow: Date | null;

jest.mock("@/lib/api/meets-api", () => ({
  ...jest.requireActual("@/lib/api/meets-api"),
  meetsList: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").suspend(() => {
    mockBuildRequest();
    return jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockFetchApiMeets());
  }),
}));
jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));
jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => mockNow));

const meet = (name: string) =>
  ({
    name,
    dates: { start: "2099-06-20", end: "2099-06-22" },
    time: { timeZoneIdentifier: "America/New_York" },
  }) as Meet;

const storedList = () => AsyncStorage.getItem(MEETS_LIST_CACHE_KEY);

describe("meetsListResource", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockNow = new Date("2026-06-20T12:00:00Z");
    mockIsNetworkAvailable.mockResolvedValue(true);
    mockFetchApiMeets.mockReset();
  });

  it("keeps the cached list when /meets answers with no meets, and answers with it", async () => {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet("Meet A"), meet("Meet B")]));
    mockFetchApiMeets.mockResolvedValueOnce([]);

    const answer = await promised(meetsListResource.revalidate());

    expect(answer.data.map((m) => m.name)).toEqual(["Meet A", "Meet B"]);

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A", "Meet B"]);
    expect(JSON.parse((await storedList()) ?? "[]")).toHaveLength(2);
  });

  it("still writes a non-empty answer over the cache", async () => {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet("Meet A"), meet("Meet B")]));
    mockFetchApiMeets.mockResolvedValueOnce([meet("Meet C")]);

    await promised(meetsListResource.revalidate());

    expect(JSON.parse((await storedList()) ?? "[]").map((m: { name: string }) => m.name)).toEqual(["Meet C"]);
  });

  it("remembers a postponement before replacing the last list containing it", async () => {
    const postponed = meet("Postponed");
    await markMeetExplicitlyDownloaded(postponed.name, true, { endDate: "2026-05-31" });
    await setCachedMeets([postponed]);
    mockFetchApiMeets.mockResolvedValueOnce([meet("Other")]);

    const answer = await promised(meetsListResource.revalidate());
    await expect(getCachedMeets()).resolves.toEqual(answer.data);
    await clearExpiredDownloadedMeets(() => answer.data);
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: postponed.name, endDate: postponed.dates.end }]);
  });

  it("keeps a confirmed date when the prior list is damaged and its replacement omits the meet", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const live = meet("Recovered");
    await markMeetExplicitlyDownloaded(live.name, true);
    mockFetchApiMeets.mockResolvedValueOnce([live]).mockResolvedValueOnce([meet("Other")]);
    try {
      await promised(meetsListResource.revalidate());
      await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, "{damaged");
      await promised(meetsListResource.revalidate());
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: live.name, endDate: live.dates.end }]);
    } finally {
      error.mockRestore();
    }
  });

  it("serves the fresh list without replacing prior dates when remembering a postponement fails", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const postponed = meet("Postponed");
    await markMeetExplicitlyDownloaded(postponed.name, true, { endDate: "2026-05-31" });
    await setCachedMeets([postponed]);
    mockFetchApiMeets.mockResolvedValueOnce([meet("Other")]);
    failNextWriteOf("meetcal_explicit_meet_downloads");

    try {
      const answer = await promised(meetsListResource.revalidate());
      expect(answer).toMatchObject({ data: [meet("Other")], stored: false });
      await expect(getCachedMeets()).resolves.toEqual([postponed]);
      await clearExpiredDownloadedMeets(() => answer.data);
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: postponed.name, endDate: postponed.dates.end }]);
    } finally {
      warned.mockRestore();
    }
  });

  it.each(["2099-06-22", ""])("remembers a failed date write of %j through an omission without an active download or trusted clock", async (end) => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const live = meet("Delayed");
    live.dates.end = end;
    const stale = { ...live, dates: { start: "2026-05-29", end: "2026-05-31" } };
    await markMeetExplicitlyDownloaded(live.name, true, { endDate: stale.dates.end });
    await setCachedMeets([stale]);
    mockFetchApiMeets.mockResolvedValueOnce([live]).mockResolvedValueOnce([meet("Other")]);
    failNextWriteOf("meetcal_explicit_meet_downloads");
    mockNow = null;
    try {
      const first = await promised(meetsListResource.revalidate());
      expect(first.stored).toBe(false);
      await clearExpiredDownloadedMeets(() => first.data);
      const second = await promised(meetsListResource.revalidate());
      expect(second.stored).toBe(true);
      mockNow = new Date("2026-06-20T12:00:00Z");
      await clearExpiredDownloadedMeets(() => second.data);
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: live.name, endDate: end }]);
    } finally {
      warned.mockRestore();
    }
  });

  it.each(["corrected", "removed"])("forgets an unsaved postponement once the meet is %s", async (change) => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const live = meet("Corrected");
    const earlier = { ...live, dates: { start: "2026-05-29", end: "2026-05-31" } };
    const mark = () => markMeetExplicitlyDownloaded(live.name, true, { endDate: earlier.dates.end });
    await mark();
    await setCachedMeets([earlier]);
    mockFetchApiMeets.mockResolvedValueOnce([live]);
    failNextWriteOf("meetcal_explicit_meet_downloads");
    try {
      await expect(promised(meetsListResource.revalidate())).resolves.toMatchObject({ stored: false });
      if (change === "corrected") {
        mockFetchApiMeets.mockResolvedValueOnce([earlier]);
        await expect(promised(meetsListResource.revalidate())).resolves.toMatchObject({ changed: false });
      } else {
        await clearMeetData(live.name);
        await mark();
      }
      mockFetchApiMeets.mockResolvedValueOnce([meet("Other")]);
      const current = await promised(meetsListResource.revalidate());
      await clearExpiredDownloadedMeets(() => current.data);
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([]);
    } finally {
      warned.mockRestore();
    }
  });

  it.each(["earlier", "unchanged"])("keeps the confirmed date over an %s saved date after a failed list write and a restart with only a clock sample", async (saved) => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const live = meet("Postponed");
    const stale = { ...live, dates: { start: "2026-05-29", end: "2026-05-31" } };
    await markMeetExplicitlyDownloaded(live.name, true, { endDate: saved === "earlier" ? stale.dates.end : live.dates.end });
    await setCachedMeets([stale]);
    mockFetchApiMeets.mockResolvedValueOnce([live]);
    failNextWriteOf(MEETS_LIST_CACHE_KEY);
    try {
      const answer = await promised(meetsListResource.revalidate());
      expect(answer).toMatchObject({ stored: false, data: [live] });
      await expect(getCachedMeets()).resolves.toEqual([stale]);
      await clearExpiredDownloadedMeets();
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: live.name, endDate: live.dates.end }]);
    } finally {
      warned.mockRestore();
    }
  });

  it("reconciles a correction matching the disk list without a clock, before the next listing omits it", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const listed = meet("Restored");
    const earlier = { ...listed, dates: { start: "2026-05-29", end: "2026-05-31" } };
    await markMeetExplicitlyDownloaded(listed.name, true, { endDate: listed.dates.end });
    await setCachedMeets([listed]);
    mockNow = null;
    mockFetchApiMeets.mockResolvedValueOnce([earlier]).mockResolvedValueOnce([listed]).mockResolvedValueOnce([meet("Other")]);
    failNextWriteOf(MEETS_LIST_CACHE_KEY);
    try {
      await expect(promised(meetsListResource.revalidate())).resolves.toMatchObject({ stored: false });
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: listed.name, endDate: earlier.dates.end }]);
      const verified = await promised(meetsListResource.revalidate());
      expect(verified.changed).toBe(false);
      await clearExpiredDownloadedMeets(() => verified.data);
      const next = await promised(meetsListResource.revalidate());
      mockNow = new Date("2026-06-20T12:00:00Z");
      await clearExpiredDownloadedMeets(() => next.data);
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: listed.name, endDate: listed.dates.end }]);
    } finally {
      warned.mockRestore();
    }
  });

  it("does not turn an incomplete schedule into an expiry date when saving another download", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const live = meet("Other");
    await savePackageEtag("Recovered", '"saved"');
    await storeSchedule("Recovered", [{ date: "Sunday, May 31", fullDate: "2026-05-31", sessions: [] }]);
    await setCachedMeets([live]);
    await AsyncStorage.setItem("meetcal_explicit_meet_downloads", "{damaged");
    try {
      await markMeetExplicitlyDownloaded(live.name, true, { endDate: live.dates.end });
      await clearExpiredDownloadedMeets(() => [live]);
      await expect(getExplicitMeetDownloadEntries()).resolves.toContainEqual(expect.objectContaining({ meet: "Recovered" }));
    } finally {
      error.mockRestore();
    }
  });

  it("cannot rebuild a removed mark while the cleared package is still on disk", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await savePackageEtag("Removed", '"saved"');
    await savePackageEtag("Kept", '"kept"');
    await AsyncStorage.setItem("meetcal_explicit_meet_downloads", "{damaged");
    mockFetchApiMeets.mockResolvedValueOnce([meet("Removed"), meet("Kept")]);
    const release = deferred();
    const set = jest.mocked(AsyncStorage.setItem);
    const write = set.getMockImplementation()!;
    let paused = false;
    set.mockImplementation(async (key, value) => {
      if (key === PACKAGE_ETAG_STORAGE_KEY) {
        paused = true;
        await release.promise;
      }
      return write(key, value);
    });
    const clearing = clearMeetData("Removed");
    try {
      await until(() => paused);
      await promised(meetsListResource.revalidate());
    } finally {
      release.resolve();
      set.mockImplementation(write);
      error.mockRestore();
      await clearing;
    }
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Kept", endDate: meet("Kept").dates.end }]);
  });

  it.each(["postponed", "unknown"])("keeps a recovered package with a %s end date despite its early schedule", async (status) => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const postponed = meet("Recovered");
    await savePackageEtag(postponed.name, '"saved"');
    await storeSchedule(postponed.name, [{ date: "Sunday, May 31", fullDate: "2026-05-31", sessions: [] }]);
    if (status === "postponed") await setCachedMeets([postponed]);
    await AsyncStorage.setItem("meetcal_explicit_meet_downloads", "{damaged");
    mockFetchApiMeets.mockResolvedValueOnce([meet("Other")]);

    try {
      const answer = await promised(meetsListResource.revalidate());
      await expect(getCachedMeets()).resolves.toEqual(answer.data);
      await clearExpiredDownloadedMeets(() => answer.data);
      const endDate = status === "postponed" ? postponed.dates.end : "";
      await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: postponed.name, endDate }]);
    } finally {
      error.mockRestore();
    }
  });

  it("writes an empty answer when there was no cache to lose", async () => {
    mockFetchApiMeets.mockResolvedValueOnce([]);

    await promised(meetsListResource.revalidate());

    await expect(storedList()).resolves.toBe("[]");
  });

  it("stores the list again after Clear Cache removed it, though it has not changed", async () => {
    mockFetchApiMeets.mockResolvedValue([meet("Meet A")]);
    await promised(meetsListResource.revalidate());
    await AsyncStorage.removeItem(MEETS_LIST_CACHE_KEY);

    await promised(meetsListResource.revalidate());

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A"]);
  });

  it("stores the list again when a refresh of the list on screen finds nothing new and Clear Cache removed the stored one", async () => {
    mockFetchApiMeets.mockResolvedValue([meet("Meet A")]);
    const shown = await promised(meetsListResource.revalidate());
    await AsyncStorage.removeItem(MEETS_LIST_CACHE_KEY);

    const answer = await promised(meetsListResource.revalidateShown(shown));

    expect(answer.changed).toBe(false);
    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A"]);
  });

  it("says a list the phone refused to store is not stored, so the next refresh writes it", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const diskFull = new Error("SQLITE_FULL");
    mockFetchApiMeets.mockResolvedValue([meet("Meet A")]);
    jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(diskFull);

    await expect(promised(meetsListResource.revalidate())).resolves.toMatchObject({ stored: false, storeError: diskFull });
    await expect(promised(meetsListResource.revalidate())).resolves.toMatchObject({ stored: true });

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A"]);
    warned.mockRestore();
  });

  it("asks nothing offline and does not report the missing connection as an error", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    mockIsNetworkAvailable.mockResolvedValue(false);

    expect(isOfflineError(await promised(meetsListResource.revalidate()).catch((error: unknown) => error))).toBe(true);

    expect(mockFetchApiMeets).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
    reported.mockRestore();
  });

  it("reports a bug thrown while asking for the list, and fails with it", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new Error("clock bug");
    mockBuildRequest.mockImplementationOnce(() => {
      throw bug;
    });

    await expect(promised(meetsListResource.revalidate())).rejects.toBe(bug);

    expect(reported.mock.calls[0]?.[1]).toBe(bug);
    reported.mockRestore();
  });

  it("warns once about a read that timed out, and does not report it as an error", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockFetchApiMeets.mockImplementation(async () => {
      throw new MeetCalApiTimeoutError("GET", "/meets", 1);
    });

    await expect(promised(meetsListResource.revalidate())).rejects.toBeInstanceOf(MeetCalApiTimeoutError);
    await expect(promised(meetsListResource.revalidate())).rejects.toBeInstanceOf(MeetCalApiTimeoutError);

    expect(warned).toHaveBeenCalledTimes(1);
    expect(reported).not.toHaveBeenCalled();
    reported.mockRestore();
    warned.mockRestore();
  });
});
