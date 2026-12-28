import AsyncStorage from "@react-native-async-storage/async-storage";
import { OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import {
  MAX_CACHED_RANKING_CLASSES,
  nationalRankingsResource,
} from "@/lib/database/fetch-national-rankings";
import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import { subscribeTestUser } from "@/test-support/subscriber";
import { writeBoundedCacheEntry } from "@/test-support/promised";
import { promised } from "@/test-support/promising";

beforeEach(subscribeTestUser);

const mockGetJson = jest.fn();

beforeAll(() => {
  setApiTransportForTests(jsonTransportStub((path, query) => mockGetJson(path, query)));
});
afterAll(() => {
  setApiTransportForTests(null);
});

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("nationalRankingsResource", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, "now").mockReturnValue(2);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps two lifters of one name under the server's ranks, and adds them to the offline cache", async () => {
    await writeBoundedCacheEntry(OFFLINE_CACHE_KEYS.nationalRankings, "Open Women's 71kg", [], 5);
    mockGetJson.mockResolvedValue([
      { name: "Athlete A", total: 250, rank: 1 },
      { name: "Athlete A", total: 240, rank: 2 },
      { name: "Athlete B", total: 240, rank: 2 },
      { name: null, total: 230, rank: 4 },
    ]);

    const result = await promised(nationalRankingsResource.revalidate("Open Men's 89kg"));

    expect(result.data).toEqual([
      { id: 0, name: "Athlete A", total: 250, rank: 1 },
      { id: 1, name: "Athlete A", total: 240, rank: 2 },
      { id: 2, name: "Athlete B", total: 240, rank: 2 },
    ]);
    expect(result.lastUpdatedAt).toBe(2);
    await expect(promised(nationalRankingsResource.loadCached("Open Men's 89kg"))).resolves.toEqual({
      data: result.data,
      lastUpdatedAt: 2,
    });
    await expect(promised(nationalRankingsResource.loadCached("Open Women's 71kg"))).resolves.toEqual({
      data: [],
      lastUpdatedAt: 2,
    });
  });

  it("serves the cached rankings for one class, ranks a list cached before Convex sent ranks, and rejects a failed refresh", async () => {
    await AsyncStorage.setItem(
      OFFLINE_CACHE_KEYS.nationalRankings,
      JSON.stringify({
        data: {
          "Open Women's 71kg": [{ id: 0, name: "Cached Athlete", total: 220, rank: 1 }],
          "Open Men's 89kg": [
            { id: 0, name: "Cached First", total: 300 },
            { id: 1, name: "Cached Second", total: 290 },
            { id: 2, name: "Cached Second Too", total: 290 },
            { id: 3, name: "Cached Fourth", total: 280 },
          ],
        },
        lastSynced: 1,
      }),
    );
    mockGetJson.mockRejectedValue(new Error("network failed"));

    await expect(promised(nationalRankingsResource.loadCached("Open Women's 71kg"))).resolves.toEqual({
      data: [{ id: 0, name: "Cached Athlete", total: 220, rank: 1 }],
      lastUpdatedAt: 1,
    });
    const cachedWithoutRanks = await promised(nationalRankingsResource.loadCached("Open Men's 89kg"));
    expect(cachedWithoutRanks?.data.map(({ rank }) => rank)).toEqual([1, 2, 2, 4]);
    await expect(promised(nationalRankingsResource.loadCached("Open Men's 102kg"))).resolves.toBeNull();
    const before = await AsyncStorage.getItem(OFFLINE_CACHE_KEYS.nationalRankings);
    await expect(promised(nationalRankingsResource.revalidate("Open Women's 71kg"))).rejects.toThrow();
    await expect(AsyncStorage.getItem(OFFLINE_CACHE_KEYS.nationalRankings)).resolves.toBe(before);
  });

  it("keeps the saved rankings when an answer comes without ranks", async () => {
    mockGetJson.mockResolvedValueOnce([{ name: "Athlete A", total: 250, rank: 1 }]);
    const saved = await promised(nationalRankingsResource.revalidate("Open Men's 89kg"));
    mockGetJson.mockResolvedValue([{ name: "Athlete A", total: 250 }]);

    await expect(promised(nationalRankingsResource.revalidate("Open Men's 89kg"))).rejects.toThrow("missing fields: rank");
    await expect(promised(nationalRankingsResource.loadCached("Open Men's 89kg"))).resolves.toMatchObject({ data: saved.data });
  });

  it(`keeps only the ${MAX_CACHED_RANKING_CLASSES} most recently viewed classes`, async () => {
    mockGetJson.mockResolvedValue([{ name: "Athlete A", total: 250, rank: 1 }]);
    for (let i = 0; i <= MAX_CACHED_RANKING_CLASSES; i += 1) {
      await promised(nationalRankingsResource.revalidate(`Class ${i}`));
    }
    await expect(promised(nationalRankingsResource.loadCached("Class 0"))).resolves.toBeNull();
    await expect(promised(nationalRankingsResource.loadCached("Class 1"))).resolves.not.toBeNull();
    await expect(
      promised(nationalRankingsResource.loadCached(`Class ${MAX_CACHED_RANKING_CLASSES}`)),
    ).resolves.not.toBeNull();
  });
});
