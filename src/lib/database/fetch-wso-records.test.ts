import { readRecordsDataByKey, readUnknown } from "@/lib/database/cached-shapes";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import {
  wsoRecordsDownloaded,
  ageGroupsOfWso,
  LAST_WSO_STORAGE_KEY,
  MAX_CACHED_WSO_RECORD_VIEWS,
  rememberedWso,
  wsoRemembered,
  wsoListResource,
  wsoRecordsResource,
  wsoToShow,
} from "@/lib/database/fetch-wso-records";
import { OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import type { RecordsData } from "@/types/records";
import { valueAt } from "@/test-support/checked-access";
import { subscribeTestUser } from "@/test-support/subscriber";
import { getOfflineCache } from "@/test-support/promised";
import { promised } from "@/test-support/promising";

beforeEach(subscribeTestUser);

const mockGetJsonArray = jest.fn();
const mockFetchApiWsoList = jest.fn();
const mockFetchApiWsoAgeGroups = jest.fn();

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

beforeAll(() => {
  setApiTransportForTests(
    jsonTransportStub((path, query) => {
      if (path === "/data/wso/") return mockFetchApiWsoList();
      if (path === "/data/wso/age-groups") return mockFetchApiWsoAgeGroups(query.wso);
      return mockGetJsonArray(path, query);
    }),
  );
});
afterAll(() => {
  setApiTransportForTests(null);
});

const WSO_KEY = OFFLINE_CACHE_KEYS.wsoRecords;
const FILTERED_KEY = OFFLINE_CACHE_KEYS.wsoRecordsFiltered;

async function seed(key: string, data: unknown, lastSynced: number) {
  await AsyncStorage.setItem(key, JSON.stringify({ data, lastSynced }));
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

async function fetchWSORecords(wso: string): Promise<RecordsData> {
  mockFetchApiWsoList.mockResolvedValueOnce([wso]);
  await promised(wsoRecordsDownloaded);
  const stored = await getOfflineCache(WSO_KEY, readRecordsDataByKey);
  return valueAt(stored!.data, wso);
}

const row = (overrides: Record<string, unknown>) => ({
  age_category: "Senior",
  gender: "Men",
  weight_class: "89kg",
  snatch_record: 150,
  cj_record: 180,
  total_record: 330,
  wso: "Carolina",
  ...overrides,
});

describe("WSO records mapping and list", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("drops rows without an age category or weight class and skips unknown genders", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ weight_class: "67kg", snatch_record: null, cj_record: null, total_record: null }),
      row({}),
      row({ age_category: null }),
      row({ weight_class: null }),
      row({ gender: "Mixed" }),
      row({ gender: null }),
      null,
    ]);

    const records = await fetchWSORecords("Carolina");

    expect(Object.keys(records)).toEqual(["Senior"]);
    expect(records.Senior?.Men?.map((record) => record.weightClass)).toEqual(["67kg", "89kg"]);
    expect(records.Senior?.Men?.[0]).toEqual({
      weightClass: "67kg",
      snatchRecord: null,
      cjRecord: null,
      totalRecord: null,
    });
    expect(records.Senior?.Women).toEqual([]);
    expect(mockGetJsonArray).toHaveBeenCalledWith("/data/wso/records", { wso: "Carolina" });
  });

  it("lists WSOs from the API and keeps the list for the next visit, sorted", async () => {
    jest.spyOn(Date, "now").mockReturnValue(5);
    mockFetchApiWsoList.mockResolvedValueOnce(["Ohio", "Carolina"]);
    await expect(promised(wsoListResource.revalidate())).resolves.toMatchObject({
      data: ["Carolina", "Ohio"],
    });

    await expect(promised(wsoListResource.loadCached())).resolves.toEqual({
      data: ["Carolina", "Ohio"],
      lastUpdatedAt: 5,
    });
  });

  it("lists WSOs from a newer download's records keys over an older browsed list", async () => {
    await seed(OFFLINE_CACHE_KEYS.wsoList, ["Old WSO"], 1);
    await seed(WSO_KEY, { Ohio: {}, carolina: {} }, 2);
    await expect(promised(wsoListResource.loadCached())).resolves.toEqual({
      data: ["carolina", "Ohio"],
      lastUpdatedAt: 2,
    });

    await seed(OFFLINE_CACHE_KEYS.wsoList, ["Newer"], 3);
    await expect(promised(wsoListResource.loadCached())).resolves.toEqual({ data: ["Newer"], lastUpdatedAt: 3 });
  });

  it("reads nothing from a stored value that is not a list", async () => {
    await seed(OFFLINE_CACHE_KEYS.wsoList, { Ohio: true }, 1);
    await expect(promised(wsoListResource.loadCached())).resolves.toBeNull();
  });
});

describe("wsoRecordsResource offline cache", () => {
  const senior = { Men: [{ weightClass: "89kg", snatchRecord: 1, cjRecord: 2, totalRecord: 3 }], Women: [{ weightClass: "71kg", snatchRecord: 4, cjRecord: 5, totalRecord: 9 }] };
  const junior = { Men: [], Women: [{ weightClass: "64kg", snatchRecord: 6, cjRecord: 7, totalRecord: 13 }] };
  const full = { Carolina: { Senior: senior, Junior: junior } };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(Date, "now").mockReturnValue(20);
    await seed(WSO_KEY, full, 10);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("derives a filtered view from the full WSO cache when no filtered copy exists", async () => {
    await expect(promised(wsoRecordsResource.loadCached("Carolina", "Senior", "Men"))).resolves.toEqual({
      data: { Senior: { Men: senior.Men, Women: [] } },
      lastUpdatedAt: 10,
    });
    await expect(promised(wsoRecordsResource.loadCached("Ohio", "Senior", "Men"))).resolves.toBeNull();
  });

  it("prefers a filtered copy written after the download over the derived view", async () => {
    const filtered = { Senior: { Men: [{ weightClass: "96kg", snatchRecord: 9, cjRecord: 9, totalRecord: 18 }], Women: [] } };
    await seed(FILTERED_KEY, { "Carolina:Senior:Men": filtered }, 15);
    await expect(promised(wsoRecordsResource.loadCached("Carolina", "Senior", "Men"))).resolves.toEqual({
      data: filtered,
      lastUpdatedAt: 15,
    });
  });

  it("prefers a download written after the filtered copy", async () => {
    const january = { Senior: { Men: [{ weightClass: "96kg", snatchRecord: 9, cjRecord: 9, totalRecord: 18 }], Women: [] } };
    await seed(FILTERED_KEY, [{ key: "Carolina:Senior:Men", data: january, lastSynced: 5 }], 5);
    await expect(promised(wsoRecordsResource.loadCached("Carolina", "Senior", "Men"))).resolves.toEqual({
      data: { Senior: { Men: senior.Men, Women: [] } },
      lastUpdatedAt: 10,
    });
  });

  it("keeps a filtered copy for a WSO the download does not have", async () => {
    const view = { Senior: { Men: [{ weightClass: "96kg", snatchRecord: 9, cjRecord: 9, totalRecord: 18 }], Women: [] } };
    await seed(FILTERED_KEY, [{ key: "Ohio:Senior:Men", data: view, lastSynced: 5 }], 5);
    await expect(promised(wsoRecordsResource.loadCached("Ohio", "Senior", "Men"))).resolves.toEqual({
      data: view,
      lastUpdatedAt: 5,
    });
  });

  it("stores a filtered refresh under its own key and never over the full WSO copy", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ age_category: "Senior", gender: "Men", weight_class: "102kg", total_record: 400 }),
    ]);

    await promised(wsoRecordsResource.revalidate("Carolina", "Senior", "Men"));

    await expect(getOfflineCache(WSO_KEY, readUnknown)).resolves.toEqual({ data: full, lastSynced: 10 });
    const stored = { Senior: { Men: [{ weightClass: "102kg", snatchRecord: 150, cjRecord: 180, totalRecord: 400 }], Women: [] } };
    await expect(promised(wsoRecordsResource.loadCached("Carolina", "Senior", "Men"))).resolves.toEqual({
      data: stored,
      lastUpdatedAt: 20,
    });
  });

  it(`keeps the ${MAX_CACHED_WSO_RECORD_VIEWS} most recently viewed filters`, async () => {
    mockGetJsonArray.mockResolvedValue([row({ age_category: "Senior", gender: "Men" })]);
    for (let i = 0; i <= MAX_CACHED_WSO_RECORD_VIEWS; i += 1) {
      await promised(wsoRecordsResource.revalidate(`WSO ${i}`, "Senior", "Men"));
    }
    await expect(promised(wsoRecordsResource.loadCached("WSO 0", "Senior", "Men"))).resolves.toBeNull();
    await expect(promised(wsoRecordsResource.loadCached("WSO 1", "Senior", "Men"))).resolves.not.toBeNull();
    await expect(getOfflineCache(WSO_KEY, readUnknown)).resolves.toEqual({ data: full, lastSynced: 10 });
  });
});

describe("ageGroupsOfWso", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("does not call the API for an empty WSO", async () => {
    await expect(promised(ageGroupsOfWso(""))).resolves.toEqual([]);
    expect(mockFetchApiWsoAgeGroups).not.toHaveBeenCalled();
  });

  it("falls back to the cached WSO's age groups and rethrows with nothing cached", async () => {
    mockFetchApiWsoAgeGroups.mockRejectedValue(new Error("down"));
    await expect(promised(ageGroupsOfWso("Carolina"))).rejects.toThrow();

    await seed(
      WSO_KEY,
      { Carolina: { Senior: { Men: [], Women: [] }, Junior: { Men: [], Women: [] } } },
      1,
    );
    await expect(promised(ageGroupsOfWso("Carolina"))).resolves.toEqual(["Senior", "Junior"]);
  });

  it("rejects a non-string age-group list from the API", async () => {
    mockFetchApiWsoAgeGroups.mockResolvedValue([{ age: "Senior" }]);
    await expect(promised(ageGroupsOfWso("Carolina"))).rejects.toThrow();
  });
});

describe("the WSO the screen shows", () => {
  it("keeps the current WSO while it is listed or the list is not in yet", () => {
    expect(wsoToShow("Ohio", "Carolina", [])).toBe("Ohio");
    expect(wsoToShow("Ohio", "Carolina", ["Carolina", "Ohio"])).toBe("Ohio");
  });

  it("opens on the remembered WSO before the list arrives, and once it is listed", () => {
    expect(wsoToShow("", "Carolina", [])).toBe("Carolina");
    expect(wsoToShow("", "Carolina", ["Carolina", "Ohio"])).toBe("Carolina");
  });

  it("falls back to the first listed WSO when neither is listed, and waits when nothing is known", () => {
    expect(wsoToShow("Gone", "Also Gone", ["Carolina", "Ohio"])).toBe("Carolina");
    expect(wsoToShow("", null, ["Carolina"])).toBe("Carolina");
    expect(wsoToShow("", null, [])).toBeNull();
  });

  it("remembers the WSO across visits, and ignores a blank one", async () => {
    await expect(promised(rememberedWso)).resolves.toBeNull();
    await promised(wsoRemembered("Ohio"));
    await expect(promised(rememberedWso)).resolves.toBe("Ohio");
    await promised(wsoRemembered("  "));
    await expect(promised(rememberedWso)).resolves.toBe("Ohio");
    await AsyncStorage.setItem(LAST_WSO_STORAGE_KEY, " ");
    await expect(promised(rememberedWso)).resolves.toBeNull();
  });

  it("warns when the WSO cannot be remembered, and lets the screen go on", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const full = new Error("SQLITE_FULL");
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(full);
    await promised(wsoRemembered("Ohio"));
    expect(warned.mock.calls[0]?.[0]).toBe("Could not remember the WSO");
    expect(warned.mock.calls[0]?.[1]).toBe(full);
    warned.mockRestore();
  });
});
