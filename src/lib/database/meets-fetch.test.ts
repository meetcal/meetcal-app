import AsyncStorage from "@react-native-async-storage/async-storage";

import { fetchApiMeets } from "@/lib/api/meets-api";
import { fetchMeetsFresh } from "@/lib/database/meets-fetch";
import { getCachedMeets, MEETS_LIST_CACHE_KEY } from "@/lib/database/meets-list-cache";
import { isOfflineError } from "@/lib/database/tagged-read";
import { isNetworkAvailable } from "@/lib/networkUtils";

jest.mock("@/lib/api/meets-api", () => ({ fetchApiMeets: jest.fn(), fetchApiMeetByName: jest.fn() }));
jest.mock("@/lib/networkUtils", () => ({ isNetworkAvailable: jest.fn() }));

const meet = (name: string) =>
  ({
    name,
    dates: { start: "2099-06-20", end: "2099-06-22" },
    time: { timeZoneIdentifier: "America/New_York" },
  }) as Awaited<ReturnType<typeof fetchApiMeets>>[number];

const storedList = () => AsyncStorage.getItem(MEETS_LIST_CACHE_KEY);

describe("fetchMeetsFresh and the cached meets list", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.mocked(isNetworkAvailable).mockResolvedValue(true);
    jest.mocked(fetchApiMeets).mockReset();
  });

  it("keeps the cached list when /meets answers with no meets, but still returns none", async () => {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet("Meet A"), meet("Meet B")]));
    jest.mocked(fetchApiMeets).mockResolvedValueOnce([]);

    await expect(fetchMeetsFresh()).resolves.toEqual([]);

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A", "Meet B"]);
    expect(JSON.parse((await storedList()) ?? "[]")).toHaveLength(2);
  });

  it("still writes a non-empty answer over the cache", async () => {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet("Meet A"), meet("Meet B")]));
    jest.mocked(fetchApiMeets).mockResolvedValueOnce([meet("Meet C")]);

    await fetchMeetsFresh();

    expect(JSON.parse((await storedList()) ?? "[]").map((m: { name: string }) => m.name)).toEqual(["Meet C"]);
  });

  it("writes an empty answer when there was no cache to lose", async () => {
    jest.mocked(fetchApiMeets).mockResolvedValueOnce([]);

    await fetchMeetsFresh();

    await expect(storedList()).resolves.toBe("[]");
  });

  it("asks nothing offline and does not report the missing connection as an error", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);

    expect(isOfflineError(await fetchMeetsFresh().catch((error: unknown) => error))).toBe(true);

    expect(fetchApiMeets).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
    reported.mockRestore();
  });
});
