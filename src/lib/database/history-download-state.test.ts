import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MeetName } from "@/data/types/meet";
import {
  historyStateForgotten,
  HISTORY_REFRESH_TTL_MS,
  pruneHistorySyncedAt,
  prunePendingHistory,
} from "@/lib/database/history-download-state";
import { promised } from "@/test-support/promising";
import { clearStorage, storedItems, whileFirstReads } from "@/test-support/stored";
import { addPendingHistoryNames, markHistorySynced, planHistoryDownload, readHistorySyncedAt, readPendingHistory, writePendingHistory } from "@/test-support/promised";

const MEETS = ["Meet A", "Meet B"] as [MeetName, MeetName];

describe("history state saved for two meets at once", () => {
  beforeEach(clearStorage);

  it("keeps both unfinished downloads", async () => {
    await whileFirstReads(
      () => writePendingHistory(MEETS[0], { names: ["Athlete A"], since: Date.now() }),
      () => addPendingHistoryNames(MEETS[1], ["Athlete B"]),
    );
    expect(Object.keys(await readPendingHistory())).toEqual(MEETS);
  });

  it("keeps both sync times", async () => {
    await whileFirstReads(() => markHistorySynced(MEETS[0]), () => markHistorySynced(MEETS[1]));
    expect(Object.keys(await readHistorySyncedAt())).toEqual(MEETS);
  });
});

it("forgets both records, along with a save under way", async () => {
  clearStorage();
  await markHistorySynced(MEETS[0]);
  await whileFirstReads(() => writePendingHistory(MEETS[0], { names: ["Athlete A"], since: Date.now() }), () => promised(historyStateForgotten));
  expect(storedItems()).toEqual({});
});

describe("history state that cannot be read for a moment", () => {
  const [FIRST, SECOND] = MEETS;
  const disk = new Error("disk");

  beforeEach(async () => {
    clearStorage();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await writePendingHistory(FIRST, { names: ["Athlete A"], since: Date.now() });
    await markHistorySynced(FIRST);
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ["recording a download", () => writePendingHistory(SECOND, { names: ["Athlete B"], since: Date.now() })],
    ["adding names", () => addPendingHistoryNames(SECOND, ["Athlete B"])],
    ["finishing a download", () => writePendingHistory(SECOND, null)],
  ])("is kept, and %s says it was not saved", async (_, save) => {
    const before = { ...storedItems() };
    await expect(save()).resolves.toBe(false);
    expect(jest.mocked(console.warn).mock.lastCall?.[1]).toBe(disk);
    expect(storedItems()).toEqual(before);
    await expect(readPendingHistory()).resolves.toHaveProperty([FIRST]);
  });

  it("is kept when a meet is marked as synced", async () => {
    await markHistorySynced(SECOND);
    expect(Object.keys(await readHistorySyncedAt())).toEqual([FIRST]);
  });

  it("says the unfinished downloads could not be read, not that there are none", async () => {
    await expect(readPendingHistory()).resolves.toBe("unreadable");
  });

  it("counts every history as due when the sync times could not be read", async () => {
    await expect(readHistorySyncedAt()).resolves.toEqual({});
  });
});

describe("pruneHistorySyncedAt", () => {
  it("drops a stamp exactly the TTL old", () => {
    const now = 10 * HISTORY_REFRESH_TTL_MS;
    expect(pruneHistorySyncedAt({ edge: now - HISTORY_REFRESH_TTL_MS }, now)).toEqual({});
  });
});

describe("planHistoryDownload", () => {
  const now = Date.UTC(2026, 5, 20, 12);
  const roster = ["Athlete A", "Athlete B", "Athlete C"];
  const base = {
    rosterNames: roster,
    pending: undefined,
    syncedAt: now - 1000,
    packageChanged: false,
    force: false,
    now,
  };

  it("fetches only the gaps while the last full sync is fresh", async () => {
    const findMissing = jest.fn(async () => ["Athlete B"]);
    await expect(planHistoryDownload({ ...base, findMissing })).resolves.toEqual({
      names: ["Athlete B"],
      fullRefresh: false,
      since: now,
      track: false,
    });
  });

  it("fetches a changed package's athletes and the gaps, tracked but not a full refresh", async () => {
    const findMissing = jest.fn(async () => ["Athlete B"]);
    await expect(
      planHistoryDownload({
        ...base,
        packageChanged: true,
        changedNames: ["athlete a", "Not On Roster"],
        findMissing,
      }),
    ).resolves.toEqual({
      names: ["Athlete A", "Athlete B"],
      fullRefresh: false,
      since: now,
      track: true,
    });
  });

  it("still refreshes the whole roster for a changed package once the last full sync is stale", async () => {
    const findMissing = jest.fn(async () => []);
    await expect(
      planHistoryDownload({
        ...base,
        syncedAt: now - HISTORY_REFRESH_TTL_MS,
        packageChanged: true,
        changedNames: ["Athlete A"],
        findMissing,
      }),
    ).resolves.toEqual({ names: roster, fullRefresh: true, since: now, track: true });
  });

  it("refreshes the whole roster over a partial pass once the full sync is due", async () => {
    const findMissing = jest.fn(async () => []);
    await expect(
      planHistoryDownload({
        ...base,
        syncedAt: now - HISTORY_REFRESH_TTL_MS,
        pending: { names: ["Athlete C"], since: now - 60_000, full: false },
        findMissing,
      }),
    ).resolves.toEqual({ names: roster, fullRefresh: true, since: now, track: true });
  });

  it("resumes an unfinished changed-package pass without stamping a full sync", async () => {
    const since = now - 60_000;
    const findMissing = jest.fn(async () => []);
    await expect(
      planHistoryDownload({
        ...base,
        pending: { names: ["Athlete C"], since, full: false },
        packageChanged: true,
        changedNames: ["Athlete A"],
        findMissing,
      }),
    ).resolves.toEqual({ names: ["Athlete C", "Athlete A"], fullRefresh: false, since, track: true });
  });

  it("refreshes the whole roster for a stale sync, without probing storage", async () => {
    const findMissing = jest.fn(async () => []);
    await expect(
      planHistoryDownload({ ...base, syncedAt: now - HISTORY_REFRESH_TTL_MS, findMissing }),
    ).resolves.toEqual({ names: roster, fullRefresh: true, since: now, track: true });
    expect(findMissing).not.toHaveBeenCalled();
  });

  it("resumes a young unfinished refresh with its remainder and the gaps", async () => {
    const since = now - 60_000;
    const findMissing = jest.fn(async () => ["Athlete A"]);
    await expect(
      planHistoryDownload({
        ...base,
        syncedAt: 0,
        pending: { names: ["athlete c", "Not On Roster"], since },
        findMissing,
      }),
    ).resolves.toEqual({ names: ["Athlete C", "Athlete A"], fullRefresh: true, since, track: true });
  });

  it("refreshes the whole roster for a package new here, over a young unfinished refresh", async () => {
    const findMissing = jest.fn(async () => []);
    await expect(
      planHistoryDownload({
        ...base,
        packageChanged: true,
        pending: { names: ["Athlete C"], since: now - 60_000 },
        findMissing,
      }),
    ).resolves.toEqual({ names: roster, fullRefresh: true, since: now, track: true });
    expect(findMissing).not.toHaveBeenCalled();
  });

  it("ignores an unfinished refresh on Refresh All or once it is older than the TTL", async () => {
    const findMissing = jest.fn(async () => []);
    const pending = { names: ["Athlete C"], since: now - 60_000 };
    await expect(
      planHistoryDownload({ ...base, force: true, pending, findMissing }),
    ).resolves.toMatchObject({ names: roster });
    await expect(
      planHistoryDownload({
        ...base,
        syncedAt: 0,
        pending: { ...pending, since: now - HISTORY_REFRESH_TTL_MS },
        findMissing,
      }),
    ).resolves.toMatchObject({ names: roster, since: now });
  });
});

describe("prunePendingHistory", () => {
  it("drops unfinished refreshes that started a TTL or more ago", () => {
    const now = Date.now();
    expect(
      prunePendingHistory(
        {
          fresh: { names: ["A"], since: now - 1 },
          edge: { names: ["B"], since: now - HISTORY_REFRESH_TTL_MS },
        },
        now,
      ),
    ).toEqual({ fresh: { names: ["A"], since: now - 1 } });
  });
});
