import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { removeAllStored } from "@/lib/database/storage-batches";
import { hasMeetEnded } from "@/lib/database/downloaded-meet-expiry";
import { inMeetTurn, offlineStoreReady } from "@/lib/database/offline-store-index";
import { promised } from "@/test-support/promising";
import { isClearRunning } from "@/lib/database/offline-clears";
import { storedDownloads, withDownloadDates } from "@/lib/database/meet-downloads-registry";
import { deferred, until } from "@/test-support/async";
import { clearStorage, failNextWriteOf, removeStoredItem, storeItem, storedItem, whileReadFails } from "@/test-support/stored";
import { MEETS_LIST_CACHE_KEY } from "@/lib/database/meets-list-cache";
import { makeEndedMeet, makeMeet } from "@/test-support/meets";
import { getExplicitlyDownloadedMeetIds, clearExpiredDownloadedMeets, getMeetData, getStoredPackageEtag, markMeetExplicitlyDownloaded, saveMeetAthletes, savePackageEtag } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();
let mockAwaitServerClock = async (): Promise<void> => {};

jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => mockTrustedNow(), () => mockAwaitServerClock()));

jest.mock("@/lib/database/storage-batches", () => {
  const actual = jest.requireActual("@/lib/database/storage-batches");
  return { ...actual, removeAllStored: jest.fn(actual.removeAllStored) };
});

describe("downloaded meet expiry on the server's clock", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const athlete = (meet: string) => ({
    memberId: `${meet}-1`,
    name: `Athlete ${meet}`,
    age: 25,
    club: "Club",
    gender: "Women",
    weightClass: "71kg",
    entryTotal: 200,
    adaptive: false,
  });
  const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
    mockTrustedNow = () => new Date();
  });

  afterEach(() => {
    jest.useRealTimers();
    mockTrustedNow = () => new Date();
    mockAwaitServerClock = async () => {};
  });

  it("waits for the server clock sample before it decides", async () => {
    await saveMeetAthletes("Ended", [athlete("Ended")] as never);
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    mockTrustedNow = () => null;
    mockAwaitServerClock = async () => {
      mockTrustedNow = () => new Date();
    };

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Ended")).resolves.toBe(false);
  });

  it("does not reject, and logs why, when a bug stops the sweep", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new TypeError("not a function");
    mockTrustedNow = () => {
      throw bug;
    };

    await expect(clearExpiredDownloadedMeets()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledWith("Error clearing expired downloaded meets:", bug);
    logged.mockRestore();
  });

  it("clears nothing, and does not reject, when the list of downloads cannot be read", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    const disk = new Error("disk");
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);

    await expect(clearExpiredDownloadedMeets()).resolves.toBeUndefined();
    await expect(isMeetExplicitlyDownloadedFor("Ended")).resolves.toBe(true);
    expect(logged).toHaveBeenCalledWith("Error clearing expired downloaded meets:", disk);
    logged.mockRestore();
  });

  it("leaves an ended meet alone when there is no server clock sample yet", async () => {
    await saveMeetAthletes("Ended", [athlete("Ended")] as never);
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    mockTrustedNow = () => null;

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Ended")).resolves.toBe(true);
    await expect(getMeetData("Ended" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete Ended" })],
    });
  });

  it("clears an ended meet once the server clock says it has ended", async () => {
    await saveMeetAthletes("Ended", [athlete("Ended")] as never);
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    mockTrustedNow = () => new Date();

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Ended")).resolves.toBe(false);
    await expect(getMeetData("Ended" as never)).resolves.toMatchObject({ athletes: [] });
  });

  it("recognizes the same legacy entry without a download timestamp across registry reads", async () => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    storeItem("meetcal_explicit_meet_downloads", JSON.stringify({ Legacy: { endDate: "2026-06-22" } }));
    let time = Date.now();
    const now = jest.spyOn(Date, "now").mockImplementation(() => ++time);
    try {
      await clearExpiredDownloadedMeets(() => [makeEndedMeet("Legacy")]);
      await expect(isMeetExplicitlyDownloadedFor("Legacy")).resolves.toBe(false);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps today's meet when only the device clock, a day ahead, says it ended", async () => {
    const realNow = Date.now();
    await saveMeetAthletes("Today", [athlete("Today")] as never);
    await markMeetExplicitlyDownloaded("Today" as never, true, { endDate: isoDate(realNow) });
    jest.useFakeTimers();
    jest.setSystemTime(realNow + 2 * DAY_MS);
    mockTrustedNow = () => new Date(realNow);

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Today")).resolves.toBe(true);
    await expect(getMeetData("Today" as never)).resolves.toMatchObject({
      athletes: [expect.objectContaining({ name: "Athlete Today" })],
    });
  });

  it("keeps sweeping when one meet fails to clear", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    for (const meet of ["Bad", "Good"]) {
      await saveMeetAthletes(meet, [athlete(meet)] as never);
      await markMeetExplicitlyDownloaded(meet as never, true, { endDate: "2020-01-01" });
    }
    const removeItem = AsyncStorage.removeItem as jest.Mock;
    const realRemove = removeItem.getMockImplementation();
    removeItem.mockImplementation(async (key: string) => {
      if (key === "meetcal_athletes_Bad") throw new Error("I/O error");
      removeStoredItem(key);
    });

    try {
      await clearExpiredDownloadedMeets();
    } finally {
      removeItem.mockImplementation(realRemove);
    }

    await expect(getMeetData("Good" as never)).resolves.toMatchObject({ athletes: [] });
    jest.restoreAllMocks();
  });

  it("keeps sweeping when clearing one meet hits a bug", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    for (const meet of ["First", "Second"]) {
      await saveMeetAthletes(meet, [athlete(meet)] as never);
      await markMeetExplicitlyDownloaded(meet as never, true, { endDate: "2020-01-01" });
    }
    const bug = new TypeError("not a function");
    jest.mocked(removeAllStored).mockReturnValueOnce(Effect.die(bug));

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Second")).resolves.toBe(false);
    expect(logged).toHaveBeenCalledWith("Error clearing expired downloaded meet:", bug);
    logged.mockRestore();
  });

  const listMeets = (meets: { name: string; end: string }[]) =>
    storeItem(
      "@meets_list_cache_v1",
      JSON.stringify(
        meets.map(({ name, end }) => ({
          name,
          dates: { start: end, end },
          time: { timeZoneIdentifier: "America/New_York" },
        })),
      ),
    );

  it("expires a postponed meet on its current end date from the meets list, and remembers it", async () => {
    await saveMeetAthletes("Postponed", [athlete("Postponed")] as never);
    await markMeetExplicitlyDownloaded("Postponed" as never, true, { endDate: "2020-01-01" });
    listMeets([{ name: "Postponed", end: "2099-06-20" }]);

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
    const downloads = JSON.parse(storedItem("meetcal_explicit_meet_downloads") ?? "{}");
    expect(downloads.Postponed.endDate).toBe("2099-06-20");

    removeStoredItem("@meets_list_cache_v1");
    await clearExpiredDownloadedMeets();
    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
  });

  it("does not expire a meet using stale dates when a postponement was published but not persisted", async () => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    const live = makeMeet("Postponed");
    await markMeetExplicitlyDownloaded(live.name, true, { endDate: live.dates.end });
    listMeets([{ name: live.name, end: "2026-05-31" }]);

    await clearExpiredDownloadedMeets(() => [live]);
    await expect(isMeetExplicitlyDownloadedFor(live.name)).resolves.toBe(true);
  });

  it.each([
    ["2026-05-20", "2026-07-03"],
    ["2026-07-03", "2026-05-20"],
    ["2026-05-20", ""],
  ])("keeps an omitted download when its saved and previously listed dates are %j and %j", async (saved, listed) => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: saved });
    listMeets([{ name: "Postponed", end: listed }]);

    await clearExpiredDownloadedMeets(() => [makeMeet("Other")]);
    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
    removeStoredItem(MEETS_LIST_CACHE_KEY);
    await clearExpiredDownloadedMeets();
    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
  });

  it("does not need the disk list when the network lists every downloaded meet", async () => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    await markMeetExplicitlyDownloaded("Ended", true, { endDate: "2026-08-01" });
    await whileReadFails(MEETS_LIST_CACHE_KEY, () => clearExpiredDownloadedMeets(() => [makeEndedMeet("Ended")]));
    await expect(isMeetExplicitlyDownloadedFor("Ended")).resolves.toBe(false);
  });

  it("removes only the confirmed ended meet when the previous list is unreadable", async () => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    await markMeetExplicitlyDownloaded("Ended", true, { endDate: "2026-07-03" });
    await markMeetExplicitlyDownloaded("Missing", true, { endDate: "2026-05-31" });
    storeItem(MEETS_LIST_CACHE_KEY, "{}");

    await clearExpiredDownloadedMeets(() => [makeEndedMeet("Ended")]);
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Missing"]));
  });

  it("defers expiry when the cached dates cannot be read", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2020-01-01" });
    listMeets([{ name: "Postponed", end: "2099-06-20" }]);

    await whileReadFails(MEETS_LIST_CACHE_KEY, clearExpiredDownloadedMeets);
    logged.mockRestore();
    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
  });

  it.each(["{damaged", "{}", JSON.stringify([makeMeet("Other"), { name: "Postponed" }])])(
    "defers destructive expiry when the cached meet list is damaged (%j)",
    async (damaged) => {
      const logged = jest.spyOn(console, "error").mockImplementation(() => {});
      await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2020-01-01" });
      storeItem(MEETS_LIST_CACHE_KEY, damaged);
      await clearExpiredDownloadedMeets();
      await clearExpiredDownloadedMeets(() => [makeMeet("Other")]);
      logged.mockRestore();
      await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
    },
  );

  it.each(["disk", "network"])("keeps a download when the %s list has a blank end date for it", async (source) => {
    const meet = makeMeet("Unscheduled");
    meet.dates.end = "";
    await markMeetExplicitlyDownloaded(meet.name, true, { endDate: "2020-01-01" });
    if (source === "disk") listMeets([{ name: meet.name, end: "" }]);
    await clearExpiredDownloadedMeets(() => source === "network" ? [meet] : null);
    await expect(isMeetExplicitlyDownloadedFor(meet.name)).resolves.toBe(true);
  });

  it("stops expiry if a postponement arrives while reading the keys to remove", async () => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    let current = [makeEndedMeet("Postponed")];
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2026-05-31" });
    jest.mocked(AsyncStorage.getAllKeys).mockImplementationOnce(async () => {
      current = [makeMeet("Postponed")];
      return [];
    });

    await clearExpiredDownloadedMeets(() => current);
    await clearExpiredDownloadedMeets();
    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
  });

  it.each(["postponed", "unscheduled"])("keeps a meet %s during expiry even if both registry writes fail", async (change) => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    const meet = "Delayed";
    let current = [makeEndedMeet(meet)];
    const latest = makeMeet(meet);
    if (change === "unscheduled") latest.dates.end = "";
    await saveMeetAthletes(meet, [athlete(meet)] as never);
    await markMeetExplicitlyDownloaded(meet, true, { endDate: "2026-05-31" });
    const failed: boolean[] = [];
    jest.mocked(AsyncStorage.getAllKeys).mockImplementationOnce(async () => {
      for (const next of [[latest], [makeMeet("Other")]]) {
        failNextWriteOf("meetcal_explicit_meet_downloads");
        failed.push(await Effect.runPromise(Effect.isFailure(withDownloadDates(next, Effect.void))));
        current = next;
      }
      return [];
    });
    try {
      await clearExpiredDownloadedMeets(() => current);
      expect(failed).toEqual([true, true]);
      expect((await Effect.runPromise(storedDownloads))[meet]?.endDate).toBe(latest.dates.end);
      await expect(getMeetData(meet)).resolves.toMatchObject({ athletes: [expect.objectContaining({ name: "Athlete Delayed" })] });
    } finally {
      await Effect.runPromise(withDownloadDates(current, Effect.void));
    }
  });

  it("checks again once a queued removal has its turn to write", async () => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    let current = [makeEndedMeet("Postponed")];
    await markMeetExplicitlyDownloaded("Postponed", true, { endDate: "2026-05-31" });
    const release = deferred();
    const writing = Effect.runPromise(inMeetTurn("Postponed", Effect.promise(() => release.promise)));
    const sweep = clearExpiredDownloadedMeets(() => current);
    try {
      await until(() => isClearRunning("Postponed"));
      current = [makeMeet("Postponed")];
    } finally {
      release.resolve();
      await writing;
      await sweep;
    }
    await clearExpiredDownloadedMeets();
    await expect(isMeetExplicitlyDownloadedFor("Postponed")).resolves.toBe(true);
  });

  it.each(["postponed", "replaced", "corrected", "damaged"])("keeps the whole package if the download is %s at the last registry read", async (change) => {
    mockTrustedNow = () => new Date("2026-06-20T12:00:00Z");
    const meet = "Postponed";
    let current = [makeEndedMeet(meet)];
    await saveMeetAthletes(meet, [athlete(meet)] as never);
    await savePackageEtag(meet, '"original"');
    await markMeetExplicitlyDownloaded(meet, true, { endDate: "2026-05-31" });
    const original = await Effect.runPromise(storedDownloads);
    const key = "meetcal_explicit_meet_downloads";
    const get = jest.mocked(AsyncStorage.getItem);
    const read = get.getMockImplementation()!;
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    get.mockImplementation(async (asked) => {
      if (asked === key && isClearRunning(meet)) {
        if (change === "postponed") current = [makeMeet(meet)];
        if (change === "replaced") storeItem(key, JSON.stringify({ [meet]: { markedAt: 1, endDate: "2026-08-01" } }));
        if (change === "corrected") storeItem(key, JSON.stringify({ [meet]: { ...original[meet], endDate: "2026-08-01" } }));
        if (change === "damaged") storeItem(key, "{damaged");
      }
      return read(asked);
    });
    try {
      await clearExpiredDownloadedMeets(() => current);
    } finally {
      get.mockImplementation(read);
      logged.mockRestore();
    }
    if (change !== "damaged") await clearExpiredDownloadedMeets();
    await expect(getStoredPackageEtag(meet)).resolves.toBe('"original"');
    await expect(getMeetData(meet)).resolves.toMatchObject({ athletes: [expect.objectContaining({ name: "Athlete Postponed" })] });
    if (change === "damaged") expect(storedItem(key)).toBe("{damaged");
    else await expect(isMeetExplicitlyDownloadedFor(meet)).resolves.toBe(true);
  });

  it("expires a meet the list says has ended even though the stored date is later", async () => {
    await saveMeetAthletes("Moved Up", [athlete("Moved Up")] as never);
    await markMeetExplicitlyDownloaded("Moved Up" as never, true, { endDate: "2099-06-20" });
    listMeets([{ name: "Moved Up", end: "2020-01-01" }]);

    await clearExpiredDownloadedMeets();

    await expect(isMeetExplicitlyDownloadedFor("Moved Up")).resolves.toBe(false);
  });

  it("still clears ended meets when saving the listed end dates fails", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await saveMeetAthletes("Ended", [athlete("Ended")] as never);
    await markMeetExplicitlyDownloaded("Ended" as never, true, { endDate: "2020-01-01" });
    await markMeetExplicitlyDownloaded("Moved" as never, true, { endDate: "2099-06-20" });
    listMeets([{ name: "Moved", end: "2099-07-01" }]);
    const setItem = AsyncStorage.setItem as jest.Mock;
    const realSet = setItem.getMockImplementation();
    setItem.mockImplementationOnce(async () => {
      throw new Error("database or disk is full (code 13 SQLITE_FULL)");
    });

    try {
      await clearExpiredDownloadedMeets();
    } finally {
      if (realSet) setItem.mockImplementation(realSet);
    }

    await expect(isMeetExplicitlyDownloadedFor("Ended")).resolves.toBe(false);
    await expect(getMeetData("Ended" as never)).resolves.toMatchObject({ athletes: [] });
    jest.restoreAllMocks();
  });

  async function isMeetExplicitlyDownloadedFor(meet: string): Promise<boolean> {
    return (await getExplicitlyDownloadedMeetIds()).has(meet);
  }
});

describe("hasMeetEnded", () => {
  it("waits until the end date is over everywhere on Earth (UTC-12)", () => {
    expect(hasMeetEnded("2026-06-20", Date.parse("2026-06-21T10:30:00Z"))).toBe(false);
    expect(hasMeetEnded("2026-06-20", Date.parse("2026-06-21T11:59:00Z"))).toBe(false);
    expect(hasMeetEnded("2026-06-20", Date.parse("2026-06-21T12:01:00Z"))).toBe(true);
  });

  it("never treats an unreadable end date as ended", () => {
    expect(hasMeetEnded("TBD", Date.parse("2030-01-01T00:00:00Z"))).toBe(false);
  });
});
