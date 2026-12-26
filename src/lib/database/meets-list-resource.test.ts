import AsyncStorage from "@react-native-async-storage/async-storage";

import { MeetCalApiTimeoutError } from "@/lib/api/meetcal-api";
import { fetchApiMeets } from "@/lib/api/meets-api";
import { getCachedMeets, MEETS_LIST_CACHE_KEY } from "@/lib/database/meets-list-cache";
import { meetsListResource } from "@/lib/database/meets-list-resource";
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

describe("meetsListResource", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.mocked(isNetworkAvailable).mockResolvedValue(true);
    jest.mocked(fetchApiMeets).mockReset();
  });

  it("keeps the cached list when /meets answers with no meets, and answers with it", async () => {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet("Meet A"), meet("Meet B")]));
    jest.mocked(fetchApiMeets).mockResolvedValueOnce([]);

    const answer = await meetsListResource.revalidate();

    expect(answer.data.map((m) => m.name)).toEqual(["Meet A", "Meet B"]);

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A", "Meet B"]);
    expect(JSON.parse((await storedList()) ?? "[]")).toHaveLength(2);
  });

  it("still writes a non-empty answer over the cache", async () => {
    await AsyncStorage.setItem(MEETS_LIST_CACHE_KEY, JSON.stringify([meet("Meet A"), meet("Meet B")]));
    jest.mocked(fetchApiMeets).mockResolvedValueOnce([meet("Meet C")]);

    await meetsListResource.revalidate();

    expect(JSON.parse((await storedList()) ?? "[]").map((m: { name: string }) => m.name)).toEqual(["Meet C"]);
  });

  it("writes an empty answer when there was no cache to lose", async () => {
    jest.mocked(fetchApiMeets).mockResolvedValueOnce([]);

    await meetsListResource.revalidate();

    await expect(storedList()).resolves.toBe("[]");
  });

  it("stores the list again after Clear Cache removed it, though it has not changed", async () => {
    jest.mocked(fetchApiMeets).mockResolvedValue([meet("Meet A")]);
    await meetsListResource.revalidate();
    await AsyncStorage.removeItem(MEETS_LIST_CACHE_KEY);

    await meetsListResource.revalidate();

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A"]);
  });

  it("stores the list again when a refresh of the list on screen finds nothing new and Clear Cache removed the stored one", async () => {
    jest.mocked(fetchApiMeets).mockResolvedValue([meet("Meet A")]);
    const shown = await meetsListResource.revalidate();
    await AsyncStorage.removeItem(MEETS_LIST_CACHE_KEY);

    const answer = await meetsListResource.revalidateShown(shown);

    expect(answer.changed).toBe(false);
    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A"]);
  });

  it("says a list the phone refused to store is not stored, so the next refresh writes it", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const diskFull = new Error("SQLITE_FULL");
    jest.mocked(fetchApiMeets).mockResolvedValue([meet("Meet A")]);
    jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(diskFull);

    await expect(meetsListResource.revalidate()).resolves.toMatchObject({ stored: false, storeError: diskFull });
    await expect(meetsListResource.revalidate()).resolves.toMatchObject({ stored: true });

    expect((await getCachedMeets()).map((m) => m.name)).toEqual(["Meet A"]);
    warned.mockRestore();
  });

  it("asks nothing offline and does not report the missing connection as an error", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);

    expect(isOfflineError(await meetsListResource.revalidate().catch((error: unknown) => error))).toBe(true);

    expect(fetchApiMeets).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
    reported.mockRestore();
  });

  it("warns once about a read that timed out, and does not report it as an error", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(fetchApiMeets).mockImplementation(async () => {
      throw new MeetCalApiTimeoutError("GET", "/meets", 1);
    });

    await expect(meetsListResource.revalidate()).rejects.toBeInstanceOf(MeetCalApiTimeoutError);
    await expect(meetsListResource.revalidate()).rejects.toBeInstanceOf(MeetCalApiTimeoutError);

    expect(warned).toHaveBeenCalledTimes(1);
    expect(reported).not.toHaveBeenCalled();
    reported.mockRestore();
    warned.mockRestore();
  });
});
