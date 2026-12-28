import AsyncStorage from "@react-native-async-storage/async-storage";

import type { MeetName } from "@/data/types/meet";
import { allDownloadsForgotten, downloadEndDatesUpdated, storedDownloads } from "@/lib/database/meet-downloads-registry";
import { offlineStoreReady } from "@/lib/database/offline-store-index";
import { promised } from "@/test-support/promising";
import { clearStorage, storedItem, storeItem, whileFirstReads } from "@/test-support/stored";
import { storeSchedule } from "@/test-support/stored-schedule";
import { getExplicitlyDownloadedMeetIds, getExplicitMeetDownloadEntries, isMeetExplicitlyDownloaded, markMeetExplicitlyDownloaded, savePackageEtag } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("explicit meet downloads", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  it("returns an empty set when nothing has been downloaded", async () => {
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set());
  });

  it("reports every downloaded meet from a single read", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as any, true);
    await markMeetExplicitlyDownloaded("Meet B" as any, true);
    await markMeetExplicitlyDownloaded("Meet B" as any, false);

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(
      new Set(["Meet A"]),
    );
  });

  it("keeps the earlier downloads when the stored list cannot be read for a moment", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as any, true);
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));

    await expect(markMeetExplicitlyDownloaded("Meet B" as any, true)).rejects.toThrow("disk");
    await markMeetExplicitlyDownloaded("Meet C" as any, true);

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A", "Meet C"]));
  });

  it("keeps a download marked while end dates are updated", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as MeetName, true);
    const snapshot = await promised(storedDownloads);
    await whileFirstReads(
      () => promised(downloadEndDatesUpdated(() => new Map([["Meet A", "2026-06-21"]]), snapshot)),
      () => markMeetExplicitlyDownloaded("Meet B" as MeetName, true),
    );
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Meet A", endDate: "2026-06-21" }, { meet: "Meet B" }]);
  });

  it("forgets every download, along with one being marked", async () => {
    await whileFirstReads(() => markMeetExplicitlyDownloaded("Meet A" as MeetName, true), () => promised(allDownloadsForgotten));
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set());
  });

  it("does not replace end dates of downloads added after the sweep started", async () => {
    const snapshot = await promised(storedDownloads);
    await markMeetExplicitlyDownloaded("New", true, { endDate: "2026-07-03" });
    await promised(downloadEndDatesUpdated(() => new Map([["New", "2026-05-20"]]), snapshot));
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "New", endDate: "2026-07-03" }]);
  });

  it("does not undo a correction made by another sweep", async () => {
    await markMeetExplicitlyDownloaded("Moved", true, { endDate: "2026-06-20" });
    const snapshot = await promised(storedDownloads);
    await promised(downloadEndDatesUpdated(() => new Map([["Moved", "2026-07-03"]]), snapshot));
    await promised(downloadEndDatesUpdated(() => new Map([["Moved", "2026-05-20"]]), snapshot));
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Moved", endDate: "2026-07-03" }]);
  });

  it("counts a meet as not downloaded while the list cannot be read, and logs why", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await markMeetExplicitlyDownloaded("Meet A" as MeetName, true);
    const disk = new Error("disk");
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);
    await expect(isMeetExplicitlyDownloaded("Meet A" as MeetName)).resolves.toBe(false);
    expect(warn.mock.lastCall?.[1]).toBe(disk);
    await expect(isMeetExplicitlyDownloaded("Meet A" as MeetName)).resolves.toBe(true);
    warn.mockRestore();
  });

  it("treats a damaged list as empty so downloads can be recorded again", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await markMeetExplicitlyDownloaded("Meet A" as any, true);
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A"]));

    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set());
    error.mockRestore();
  });

  it("keeps the meets whose packages are stored when a download is added to a damaged list", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await savePackageEtag("Meet A", '"a"');
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await markMeetExplicitlyDownloaded("Meet B", true);
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A", "Meet B"]));
    error.mockRestore();
  });

  it("rebuilds a damaged list from stored results too, with each meet's last scheduled day", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await savePackageEtag("Tagged", '"a"');
    storeItem("meetcal_lifting_results_Untagged", "{}");
    storeItem("meetcal_lifting_results_Untagged__chunk_1", "[]");
    storeItem("meetcal_athletes_Only Opened", "[]");
    await storeSchedule("Untagged", [
      { date: "Sunday, June 21", fullDate: "2026-06-21", sessions: [] },
      { date: "Saturday, June 20", fullDate: "2026-06-20", sessions: [] },
    ]);
    storeItem("meetcal_explicit_meet_downloads", "{oops");

    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([
      { meet: "Tagged" },
      { meet: "Untagged", endDate: "2026-06-21" },
    ]);
    error.mockRestore();
  });

  it("prefers the listed end date to a schedule that stops early", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await savePackageEtag("Meet A", '"a"');
    await storeSchedule("Meet A", [{ date: "Saturday, June 20", fullDate: "2026-06-20", sessions: [] }]);
    storeItem("@meets_list_cache_v1", JSON.stringify([{ name: "Meet A", dates: { start: "2026-06-20", end: "2026-06-28" }, time: { timeZoneIdentifier: "America/New_York" } }]));
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Meet A", endDate: "2026-06-28" }]);
    error.mockRestore();
  });

  it("ignores a scheduled day that is not a date", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await savePackageEtag("Meet A", '"a"');
    const days = ["TBD", "2026-06-20"].map((fullDate) => ({ date: fullDate, fullDate, sessions: [] }));
    storeItem("meetcal_schedule_Meet A", JSON.stringify(days));
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Meet A", endDate: "2026-06-20" }]);
    error.mockRestore();
  });

  it("rebuilds a meet whose schedule storage refuses to read", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await savePackageEtag("Meet A", '"a"');
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation()!;
    getItem.mockImplementation(async (key) => {
      if (key === "meetcal_schedule_Meet A") throw new Error("disk");
      return read(key);
    });
    await expect(getExplicitMeetDownloadEntries().finally(() => getItem.mockImplementation(read))).resolves.toEqual([{ meet: "Meet A" }]);
    error.mockRestore();
    warn.mockRestore();
  });

  it("still rebuilds a meet whose schedule cannot be read", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await savePackageEtag("Meet A", '"a"');
    storeItem("meetcal_schedule_Meet A", "{oops");
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await expect(getExplicitMeetDownloadEntries()).resolves.toEqual([{ meet: "Meet A" }]);
    error.mockRestore();
    warn.mockRestore();
  });

  it("leaves a damaged list as it is when a download is removed", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await markMeetExplicitlyDownloaded("Meet A", false);
    expect(storedItem("meetcal_explicit_meet_downloads")).toBe("{oops");
    error.mockRestore();
  });

  it("keeps a download whose own entry is damaged", async () => {
    storeItem("meetcal_explicit_meet_downloads", '{"Meet A":null}');
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A"]));
  });
});
