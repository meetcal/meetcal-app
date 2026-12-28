import { readUnknown } from "@/lib/database/cached-shapes";
import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/test-support/promised-transport";
import {
  recordsDownloaded,
  federationRecordsResource,
  ageGroupsOfFederation,
  recordFederations,
} from "@/lib/database/fetch-records";
import { OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import type { RecordsData } from "@/types/records";
import { subscribeTestUser } from "@/test-support/subscriber";
import { clearStorage, isStored, storeItem, storedItem } from "@/test-support/stored";
import { getOfflineCache } from "@/test-support/promised";
import { promised } from "@/test-support/promising";

beforeEach(subscribeTestUser);

const mockGetJsonArray = jest.fn();
jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));
beforeAll(() => {
  setApiTransportForTests(jsonTransportStub((path, query) => mockGetJsonArray(path, query)));
});
afterAll(() => {
  setApiTransportForTests(null);
});

const fetchRecords = async (federation: string): Promise<RecordsData> =>
  (await promised(federationRecordsResource.revalidate(federation))).data;

const row = (overrides: Record<string, unknown>) => ({
  age_category: "Senior",
  gender: "Men",
  weight_class: "89kg",
  snatch_record: 170,
  cj_record: 210,
  total_record: 380,
  record_type: "USAW",
  ...overrides,
});

const seniorMen = (snatchRecord: number): RecordsData => ({
  Senior: {
    Men: [{ weightClass: "89kg", snatchRecord, cjRecord: 2, totalRecord: 3 }],
    Women: [],
  },
});

describe("federationRecordsResource and ageGroupsOfFederation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearStorage();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("drops rows without their keys, keeps the requested federation, and keeps the server's weight-class order", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ weight_class: "67kg", snatch_record: 140, cj_record: 170, total_record: 300 }),
      row({}),
      row({ gender: "women", weight_class: "71kg" }),
      row({ record_type: "IWF" }),
      row({ age_category: null }),
      row({ record_type: null }),
      row({ weight_class: "" }),
    ]);

    const records = await fetchRecords("USAW");

    expect(records.Senior?.Men?.map((record) => record.weightClass)).toEqual(["67kg", "89kg"]);
    expect(records.Senior?.Women).toEqual([
      { weightClass: "71kg", snatchRecord: 170, cjRecord: 210, totalRecord: 380 },
    ]);
    await expect(promised(federationRecordsResource.loadCached("USAW"))).resolves.toEqual({
      data: records,
      lastUpdatedAt: expect.any(Number),
    });
  });

  it("keeps a class with an unset lift, and an all-zero masters class", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ age_category: "Masters 60", weight_class: "58kg", snatch_record: 40, cj_record: null, total_record: null }),
      row({ age_category: "Masters 85", gender: "Women", weight_class: "48kg", snatch_record: 0, cj_record: 0, total_record: 0 }),
    ]);

    const records = await fetchRecords("USAW");

    expect(records["Masters 60"]?.Men).toEqual([
      { weightClass: "58kg", snatchRecord: 40, cjRecord: null, totalRecord: null },
    ]);
    expect(records["Masters 85"]?.Women).toEqual([
      { weightClass: "48kg", snatchRecord: 0, cjRecord: 0, totalRecord: 0 },
    ]);
  });

  it("browsing never writes the offline download's entry", async () => {
    mockGetJsonArray.mockResolvedValue([row({})]);

    await fetchRecords("USAW");

    await expect(getOfflineCache(OFFLINE_CACHE_KEYS.records, readUnknown)).resolves.toBeNull();
    expect(isStored(OFFLINE_CACHE_KEYS.recordsBrowse)).toBe(true);
  });

  it("leaves a month-old download and its sync time alone when browsing", async () => {
    const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    storeItem(
      OFFLINE_CACHE_KEYS.records,
      JSON.stringify({ data: { USAW: seniorMen(1), IWF: seniorMen(2) }, lastSynced: monthAgo }),
    );
    mockGetJsonArray.mockResolvedValue([row({ snatch_record: 175 })]);

    await fetchRecords("USAW");

    await expect(getOfflineCache(OFFLINE_CACHE_KEYS.records, readUnknown)).resolves.toEqual({
      data: { USAW: seniorMen(1), IWF: seniorMen(2) },
      lastSynced: monthAgo,
    });
    await expect(promised(federationRecordsResource.loadCached("USAW"))).resolves.toMatchObject({
      data: { Senior: { Men: [expect.objectContaining({ snatchRecord: 175 })] } },
    });
    await expect(promised(federationRecordsResource.loadCached("IWF"))).resolves.toEqual({
      data: seniorMen(2),
      lastUpdatedAt: monthAgo,
    });
  });

  it("serves a download newer than the browsed copy", async () => {
    mockGetJsonArray.mockResolvedValue([row({ snatch_record: 150 })]);
    await fetchRecords("USAW");
    mockGetJsonArray.mockResolvedValue([row({ snatch_record: 180 }), row({ record_type: "IWF" })]);
    await new Promise((resolve) => setTimeout(resolve, 2));

    await promised(recordsDownloaded);

    await expect(promised(federationRecordsResource.loadCached("USAW"))).resolves.toMatchObject({
      data: { Senior: { Men: [expect.objectContaining({ snatchRecord: 180 })] } },
    });
  });

  it("lists each age group once, and none without a federation", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ age_category: "Senior" }),
      row({ age_category: "Masters 35-39" }),
      row({ age_category: "Senior" }),
    ]);
    await expect(promised(ageGroupsOfFederation("USAW"))).resolves.toEqual(["Senior", "Masters 35-39"]);
    await expect(promised(ageGroupsOfFederation(""))).resolves.toEqual([]);
  });

  it("falls back to the cached federation for age groups and rejects the records fetch", async () => {
    mockGetJsonArray.mockRejectedValue(new Error("down"));
    const downloaded = JSON.stringify({
      data: {
        USAW: {
          Senior: { Men: [{ weightClass: "89kg", snatchRecord: 1, cjRecord: 2, totalRecord: 3 }], Women: [] },
          Junior: { Men: [], Women: [] },
        },
      },
      lastSynced: 1,
    });
    storeItem(OFFLINE_CACHE_KEYS.records, downloaded);

    await expect(promised(ageGroupsOfFederation("USAW"))).resolves.toEqual(["Senior", "Junior"]);
    await expect(fetchRecords("USAW")).rejects.toThrow("down");
    expect(storedItem(OFFLINE_CACHE_KEYS.records)).toBe(downloaded);
    expect(isStored(OFFLINE_CACHE_KEYS.recordsBrowse)).toBe(false);

    clearStorage();
    await expect(promised(ageGroupsOfFederation("USAW"))).rejects.toThrow("down");
  });
});

describe("recordFederations", () => {
  beforeEach(() => {
    mockGetJsonArray.mockReset();
    clearStorage();
  });

  it("lists the federations the records categories name, USAW first, without downloading records", async () => {
    mockGetJsonArray.mockImplementation(async (path: string) => {
      if (path !== "/data/record-categories") throw new Error(`unexpected ${path}`);
      return [
        { record_type: "UMWF", gender: "Men", age_category: "Senior" },
        { record_type: "IMWA", gender: "Men", age_category: "Senior" },
        { record_type: "USAW", gender: "Women", age_category: "Junior" },
        { record_type: "IWF", gender: "Men", age_category: "Senior" },
        { record_type: "IMWA", gender: "Women", age_category: "Senior" },
        { record_type: null, gender: "Men", age_category: "Senior" },
        "not a row",
      ];
    });
    await expect(promised(recordFederations)).resolves.toEqual(["USAW", "IMWA", "IWF", "UMWF"]);
  });

  it("lists one federation's age groups from the categories", async () => {
    mockGetJsonArray.mockImplementation(async () => [
      { record_type: "USAW", gender: "Men", age_category: "Senior" },
      { record_type: "USAW", gender: "Women", age_category: "Senior" },
      { record_type: "USAW", gender: "Men", age_category: "U15" },
      { record_type: "IWF", gender: "Men", age_category: "Junior" },
    ]);
    await expect(promised(ageGroupsOfFederation("USAW"))).resolves.toEqual(["Senior", "U15"]);
  });

  it("asks the server for one federation's records only", async () => {
    mockGetJsonArray.mockImplementation(async (path: string, query: Record<string, string>) => {
      expect(path).toBe("/data/records");
      expect(query).toEqual({ federation: "IWF" });
      return [row({ record_type: "IWF" })];
    });
    await expect(promised(federationRecordsResource.revalidate("IWF"))).resolves.toMatchObject({ changed: true });
  });

  it("falls back to the federations stored on the device", async () => {
    mockGetJsonArray.mockRejectedValue(new Error("down"));
    await expect(promised(recordFederations)).rejects.toThrow("down");

    storeItem(
      OFFLINE_CACHE_KEYS.records,
      JSON.stringify({ data: { IWF: {}, USAW: {} }, lastSynced: 1 }),
    );
    storeItem(
      OFFLINE_CACHE_KEYS.recordsBrowse,
      JSON.stringify({ data: [{ key: "IMWA", data: {}, lastSynced: 2 }], lastSynced: 2 }),
    );
    await expect(promised(recordFederations)).resolves.toEqual(["USAW", "IMWA", "IWF"]);
  });
});
