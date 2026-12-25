import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/lib/api/transport";
import { standardsResource } from "@/lib/database/fetch-standards";
import { subscribeTestUser } from "@/test-support/subscriber";

beforeEach(subscribeTestUser);

const mockGetJsonArray = jest.fn();
const mockGetOfflineCache = jest.fn();
const mockSetOfflineCache = jest.fn();

jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(async () => true),
}));
jest.mock("@/lib/database/offline-cache", () => ({
  OFFLINE_CACHE_KEYS: { standards: "@offline_cache/standards" },
  getOfflineCache: (...args: unknown[]) => mockGetOfflineCache(...args),
  setOfflineCache: (...args: unknown[]) => mockSetOfflineCache(...args),
}));

beforeAll(() => {
  setApiTransportForTests(jsonTransportStub((path, query) => mockGetJsonArray(path, query)));
});
afterAll(() => {
  setApiTransportForTests(null);
});

const fetchStandards = async () => (await standardsResource.revalidate()).data;

const row = (overrides: Record<string, unknown>) => ({
  age_category: "Senior",
  gender: "Men",
  weight_class: "89kg",
  standard_a: 300,
  standard_b: 280,
  ...overrides,
});

describe("standardsResource", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSetOfflineCache.mockImplementation(async (_key: string, data: unknown) => ({
      data,
      lastSynced: 1,
    }));
    mockGetOfflineCache.mockResolvedValue(null);
  });

  it("drops malformed rows instead of failing the whole payload", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ weight_class: "67kg", standard_a: null, standard_b: null }),
      row({}),
      row({ age_category: null }),
      row({ gender: null }),
      row({ weight_class: null }),
      row({ age_category: "Masters" }),
      null,
    ]);

    const standards = await fetchStandards();

    expect(standards.senior?.men).toEqual([
      { weightClass: "67kg", a: null, b: null },
      { weightClass: "89kg", a: 300, b: 280 },
    ]);
    expect(standards.senior?.women).toEqual([]);
    expect(Object.keys(standards).sort()).toEqual(["junior", "senior", "u15", "youth"]);
    expect(mockSetOfflineCache).toHaveBeenCalledWith("@offline_cache/standards", standards, null);
  });

  it("keeps a U15 row whose B standard is 0", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({ age_category: "U15", weight_class: "55kg", standard_a: 184, standard_b: 0 }),
    ]);

    const standards = await fetchStandards();

    expect(standards.u15?.men).toEqual([{ weightClass: "55kg", a: 184, b: 0 }]);
  });

  it("rejects when the API fails, leaving the cached copy to the screen", async () => {
    mockGetJsonArray.mockRejectedValue(new Error("down"));
    await expect(fetchStandards()).rejects.toThrow("down");
    expect(mockSetOfflineCache).not.toHaveBeenCalled();
  });

  it("shows an empty fresh answer but leaves the stored download untouched", async () => {
    mockGetOfflineCache.mockResolvedValue({ data: { u15: { men: [], women: [] }, youth: { men: [], women: [] }, junior: { men: [], women: [] }, senior: { men: [{ weightClass: "89kg", a: 300, b: 280 }], women: [] } }, lastSynced: 5 });
    mockGetJsonArray.mockResolvedValue([row({ age_category: "Masters" })]);

    await expect(fetchStandards()).resolves.toEqual({ u15: { men: [], women: [] }, youth: { men: [], women: [] }, junior: { men: [], women: [] }, senior: { men: [], women: [] } });
    expect(mockSetOfflineCache).not.toHaveBeenCalled();
  });
});
