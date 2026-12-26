import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  clubMeetsResource,
  clubMeetStatsResource,
  MAX_CACHED_CLUB_MEET_LISTS,
  MAX_CACHED_CLUB_MEET_STATS,
} from "@/lib/database/fetch-club-stats";
import { OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import { failNextWriteOf, storeItem } from "@/test-support/stored";
import { promised } from "@/lib/effects";
const { attempting: mockAttempting } = jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects");
const mockFetchApiClubMeets = jest.fn();
const mockFetchApiClubMeetStats = jest.fn();

jest.mock("@/lib/api/clubs-api", () => ({
  clubMeets: (...args: unknown[]) => mockAttempting(() => mockFetchApiClubMeets(...args)),
  clubMeetStats: (...args: unknown[]) => mockAttempting(() => mockFetchApiClubMeetStats(...args)),
}));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(async () => true),
}));


const STATS_ROW = {
  total_athletes: 3,
  gold_medals: 1,
  silver_medals: 0,
  bronze_medals: 2,
  total_prs: 4,
  perfect_6_for_6: 1,
  total_weight_lifted: 1234,
};

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

it("says a club's meets the phone refused to store are not stored, so the next refresh writes them", async () => {
  const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
  const diskFull = new Error("SQLITE_FULL");
  mockFetchApiClubMeets.mockResolvedValue([{ meet: "Nationals", date: "2026-06-20" }]);
  jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(diskFull);

  await expect(promised(clubMeetsResource.revalidate("Club"))).resolves.toMatchObject({ stored: false, storeError: diskFull });
  await expect(promised(clubMeetsResource.revalidate("Club"))).resolves.toMatchObject({ stored: true });

  await expect(promised(clubMeetsResource.loadCached("Club"))).resolves.toMatchObject({ data: [{ meet: "Nationals" }] });
  warned.mockRestore();
});

const STORED_STATS = {
  totalAthletes: 1,
  goldMedals: 1,
  silverMedals: 0,
  bronzeMedals: 0,
  totalPRs: 1,
  perfect6for6: 0,
  totalWeightLifted: 200,
  snatchMakeRate: 66.7,
  cjMakeRate: 100,
  combinedMakeRate: 83.3,
};

describe("club stats mappers", () => {
  it("maps meet stats and tolerates a missing athlete_results section", async () => {
    mockFetchApiClubMeetStats.mockResolvedValue(STATS_ROW);

    const result = await promised(clubMeetStatsResource.revalidate("Club", "Meet"));

    expect(result.data).toEqual({
      totalAthletes: 3,
      goldMedals: 1,
      silverMedals: 0,
      bronzeMedals: 2,
      totalPRs: 4,
      perfect6for6: 1,
      totalWeightLifted: 1234,
      snatchMakeRate: null,
      cjMakeRate: null,
      combinedMakeRate: null,
    });
    await expect(promised(clubMeetStatsResource.loadCached("Club", "Meet"))).resolves.toEqual({
      data: result.data,
      lastUpdatedAt: result.lastUpdatedAt,
    });
  });

  it("keeps the meet stats without the per-athlete list", async () => {
    mockFetchApiClubMeetStats.mockResolvedValue({
      total_athletes: 1,
      gold_medals: 0,
      silver_medals: 0,
      bronze_medals: 0,
      total_prs: 0,
      perfect_6_for_6: 0,
      total_weight_lifted: 0,
      snatch_make_rate: 0.5,
      athlete_results: [
        {
          name: "Athlete A",
          weight_class: "89kg",
          snatch_best: 100,
          cj_best: 120,
          total: 220,
          body_weight: 88.5,
          medal: null,
          is_pr: true,
          perfect_lifts: false,
        },
      ],
    });

    const result = await promised(clubMeetStatsResource.revalidate("Club", "Meet"));
    expect(result.data.snatchMakeRate).toBe(0.5);
    expect(result.data).not.toHaveProperty("athleteResults");
    expect(await AsyncStorage.getItem(OFFLINE_CACHE_KEYS.clubMeetStats)).not.toContain("Athlete A");
  });
});

describe("a club's meets (#209)", () => {
  it("are the server's meets newest first, kept for offline browsing", async () => {
    mockFetchApiClubMeets.mockResolvedValue([
      { meet: "2025 Howard Cohen", date: "2025-12-11" },
      { meet: "Arnold", date: null },
      { meet: "2026 USA Masters Nationals", date: "2026-03-27" },
      { meet: "Typo Open", date: "2026-02-30" },
    ]);

    const meets = await promised(clubMeetsResource.revalidate("Club"));

    expect(mockFetchApiClubMeets).toHaveBeenCalledWith("Club");
    expect(meets.data).toEqual([
      { meet: "2026 USA Masters Nationals", date: "2026-03-27" },
      { meet: "2025 Howard Cohen", date: "2025-12-11" },
      { meet: "Arnold", date: null },
      { meet: "Typo Open", date: null },
    ]);
    await expect(promised(clubMeetsResource.loadCached("Club"))).resolves.toEqual({
      data: meets.data,
      lastUpdatedAt: meets.lastUpdatedAt,
    });
  });

  it("are read offline from the athlete list an earlier version cached, until the club is browsed again", async () => {
    await AsyncStorage.setItem(
      OFFLINE_CACHE_KEYS.clubAthletes,
      JSON.stringify({
        data: [
          {
            key: "Club",
            lastSynced: 7,
            data: [
              { member_id: "1", name: "A", club: "Club", meet: "Old Meet", meet_date: "2025-01-04" },
              { member_id: "2", name: "B", club: "Club", meet: "New Meet", meet_date: "2026-01-04" },
              { member_id: "3", name: "C", club: "Club", meet: "New Meet" },
              { member_id: "4", name: "D", club: "Club" },
              null,
            ],
          },
        ],
        lastSynced: 7,
      }),
    );

    await expect(promised(clubMeetsResource.loadCached("Club"))).resolves.toEqual({
      data: [
        { meet: "New Meet", date: "2026-01-04" },
        { meet: "Old Meet", date: "2025-01-04" },
      ],
      lastUpdatedAt: 7,
    });
    await expect(promised(clubMeetsResource.loadCached("Other Club"))).resolves.toBeNull();

    mockFetchApiClubMeets.mockResolvedValue([{ meet: "Fresh Meet", date: "2026-10-03" }]);
    await promised(clubMeetsResource.revalidate("Club"));
    await expect(promised(clubMeetsResource.loadCached("Club"))).resolves.toMatchObject({
      data: [{ meet: "Fresh Meet", date: "2026-10-03" }],
    });
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.clubAthletes)).resolves.toBeNull();
  });

  it("keep the list an earlier version cached while the new one could not be stored", async () => {
    const earlier = JSON.stringify({ data: [{ key: "Club", lastSynced: 7, data: [{ meet: "Old Meet", meet_date: "2025-01-04" }] }], lastSynced: 7 });
    await AsyncStorage.setItem(OFFLINE_CACHE_KEYS.clubAthletes, earlier);
    jest.spyOn(console, "error").mockImplementation(() => {});
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation();
    getItem.mockImplementation(async (key) => {
      if (key === OFFLINE_CACHE_KEYS.clubMeets) throw new Error("disk");
      return read?.(key) ?? null;
    });
    mockFetchApiClubMeets.mockResolvedValue([{ meet: "Fresh Meet", date: "2026-10-03" }]);

    await promised(clubMeetsResource.revalidate("Club"));
    getItem.mockImplementation(read);
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.clubAthletes)).resolves.toBe(earlier);
  });

  it("count as stored when only the older athlete list could not be removed", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    storeItem(
      OFFLINE_CACHE_KEYS.clubAthletes,
      JSON.stringify({
        data: ["Club", "Other Club"].map((key) => ({ key, lastSynced: 7, data: [{ club: key, meet: "Old Meet" }] })),
        lastSynced: 7,
      }),
    );
    mockFetchApiClubMeets.mockResolvedValue([{ meet: "Fresh Meet", date: "2026-10-03" }]);
    failNextWriteOf(OFFLINE_CACHE_KEYS.clubAthletes);

    const result = await promised(clubMeetsResource.revalidate("Club"));

    expect(result.stored).not.toBe(false);
    expect(result.lastUpdatedAt).not.toBeNull();
    expect(warn).toHaveBeenCalled();
    await expect(promised(clubMeetsResource.loadCached("Club"))).resolves.toMatchObject({
      data: [{ meet: "Fresh Meet", date: "2026-10-03" }],
    });
    warn.mockRestore();
  });

  it("are not fetched offline", async () => {
    const { isNetworkAvailable } = jest.requireMock("@/lib/networkUtils") as { isNetworkAvailable: jest.Mock };
    isNetworkAvailable.mockResolvedValueOnce(false);
    await expect(promised(clubMeetsResource.revalidate("Club"))).rejects.toThrow("Offline");
    expect(mockFetchApiClubMeets).not.toHaveBeenCalled();
  });
});

describe("club browse caches are bounded", () => {
  it(`keeps the ${MAX_CACHED_CLUB_MEET_LISTS} most recently viewed clubs' meets`, async () => {
    mockFetchApiClubMeets.mockResolvedValue([{ meet: "Meet", date: null }]);
    for (let i = 0; i <= MAX_CACHED_CLUB_MEET_LISTS; i += 1) {
      await promised(clubMeetsResource.revalidate(`Club ${i}`));
    }
    await expect(promised(clubMeetsResource.loadCached("Club 0"))).resolves.toBeNull();
    await expect(promised(clubMeetsResource.loadCached("Club 1"))).resolves.not.toBeNull();
  });

  it(`keeps the ${MAX_CACHED_CLUB_MEET_STATS} most recently viewed meet stats`, async () => {
    mockFetchApiClubMeetStats.mockResolvedValue(STATS_ROW);
    for (let i = 0; i <= MAX_CACHED_CLUB_MEET_STATS; i += 1) {
      await promised(clubMeetStatsResource.revalidate("Club", `Meet ${i}`));
    }
    await expect(promised(clubMeetStatsResource.loadCached("Club", "Meet 0"))).resolves.toBeNull();
    await expect(promised(clubMeetStatsResource.loadCached("Club", "Meet 1"))).resolves.not.toBeNull();
  });

  it("reads a stats entry stored before the athlete list was dropped, without it", async () => {
    await AsyncStorage.setItem(
      OFFLINE_CACHE_KEYS.clubMeetStats,
      JSON.stringify({
        data: { "Club::Meet": { ...STORED_STATS, athleteResults: [{ name: "Old" }] } },
        lastSynced: 7,
      }),
    );
    await expect(promised(clubMeetStatsResource.loadCached("Club", "Meet"))).resolves.toEqual({
      data: STORED_STATS,
      lastUpdatedAt: 7,
    });
  });

  it("reads a stored stats entry missing a count as nothing cached", async () => {
    const { goldMedals: _missing, ...partial } = STORED_STATS;
    await AsyncStorage.setItem(
      OFFLINE_CACHE_KEYS.clubMeetStats,
      JSON.stringify({ data: { "Club::Meet": partial }, lastSynced: 7 }),
    );
    await expect(promised(clubMeetStatsResource.loadCached("Club", "Meet"))).resolves.toBeNull();
  });
});

describe("club endpoint boundary validation", () => {
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects a stats body missing a required count instead of persisting it", async () => {
    const { total_athletes: _missing, ...withoutTotal } = STATS_ROW;
    mockFetchApiClubMeetStats.mockResolvedValue(withoutTotal);

    await expect(promised(clubMeetStatsResource.revalidate("Club", "Meet"))).rejects.toThrow(
      /total_athletes/,
    );
    await expect(promised(clubMeetStatsResource.loadCached("Club", "Meet"))).resolves.toBeNull();
  });

  it("rejects a non-numeric make rate", async () => {
    mockFetchApiClubMeetStats.mockResolvedValue({ ...STATS_ROW, snatch_make_rate: "78%" });

    await expect(promised(clubMeetStatsResource.revalidate("Club", "Meet"))).rejects.toThrow(
      /snatch_make_rate/,
    );
  });

  it("rejects NaN and null counts, and accepts a null make rate as absent", async () => {
    mockFetchApiClubMeetStats.mockResolvedValue({ ...STATS_ROW, gold_medals: null });
    await expect(promised(clubMeetStatsResource.revalidate("Club", "Meet"))).rejects.toThrow(/gold_medals/);

    mockFetchApiClubMeetStats.mockResolvedValue({ ...STATS_ROW, total_prs: Number.NaN });
    await expect(promised(clubMeetStatsResource.revalidate("Club", "Meet"))).rejects.toThrow(/total_prs/);

    mockFetchApiClubMeetStats.mockResolvedValue({ ...STATS_ROW, cj_make_rate: null });
    const result = await promised(clubMeetStatsResource.revalidate("Club", "Meet"));
    expect(result.data.cjMakeRate).toBeNull();
  });

  it("has no make rate for a lift nobody took, online or from the phone, and 0 for one everybody missed", async () => {
    mockFetchApiClubMeetStats.mockResolvedValue({
      ...STATS_ROW,
      snatch_make_rate: 0,
      cj_make_rate: 0,
      combined_make_rate: 0,
      snatch_attempts: 3,
      cj_attempts: 0,
    });
    const rates = { snatchMakeRate: 0, cjMakeRate: null, combinedMakeRate: 0 };

    expect((await promised(clubMeetStatsResource.revalidate("Club", "Meet"))).data).toMatchObject(rates);
    expect((await promised(clubMeetStatsResource.loadCached("Club", "Meet")))?.data).toMatchObject(rates);

    mockFetchApiClubMeetStats.mockResolvedValue({ ...STATS_ROW, snatch_attempts: 0, cj_attempts: 0 });
    expect((await promised(clubMeetStatsResource.revalidate("Club", "Meet"))).data.combinedMakeRate).toBeNull();
  });
});
