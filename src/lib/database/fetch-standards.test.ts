import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/lib/api/transport";
import { standardsResource } from "@/lib/database/fetch-standards";
import { setAccessPassSource } from "@/lib/api/premium-queries";
import { deferred } from "@/test-support/async";
import { readCopy, saveCopy } from "@/test-support/offline-cache";
import { subscribeTestUser } from "@/test-support/subscriber";
import { promised } from "@/lib/effects";

beforeEach(subscribeTestUser);

const mockGetJsonArray = jest.fn();

jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(async () => true),
}));
jest.mock("@/lib/database/offline-cache", () => jest.requireActual("@/test-support/offline-cache"));

beforeAll(() => {
  setApiTransportForTests(jsonTransportStub((path, query) => mockGetJsonArray(path, query)));
});
afterAll(() => {
  setApiTransportForTests(null);
});

const fetchStandards = async () => (await promised(standardsResource.revalidate())).data;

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
    saveCopy.mockImplementation(async (_key: string, data: unknown) => ({
      data,
      lastSynced: 1,
    }));
    readCopy.mockResolvedValue(null);
  });

  it.each(["load", "persist"])("rejects a read that switches accounts during cache %s", async (stage) => {
    const started = deferred<void>();
    const pending = deferred<null>();
    const cache = stage === "load" ? readCopy : saveCopy;
    cache.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    mockGetJsonArray.mockResolvedValue([row({})]);
    const previous = fetchStandards();
    await started.promise;
    subscribeTestUser();
    const received = jest.fn();
    const unsubscribe = standardsResource.subscribe(standardsResource.getKey(), received);
    try {
      pending.resolve(null);
      await expect(previous).rejects.toThrow("Account changed");
      expect(received).not.toHaveBeenCalled();
      expect(mockGetJsonArray).toHaveBeenCalledTimes(stage === "load" ? 0 : 1);
    } finally {
      unsubscribe();
    }
  });

  it("does not show the stored copy to an account that signed in while it was read", async () => {
    const pending = deferred<null>();
    readCopy.mockReturnValueOnce(pending.promise);
    const stored = promised(standardsResource.loadCached());
    subscribeTestUser();
    pending.resolve(null);
    await expect(stored).rejects.toThrow("Account changed");
  });

  it("finishes a read that a purchase opened before the subscriber's pass source arrived", async () => {
    setAccessPassSource(null);
    const pending = deferred<null>();
    readCopy.mockReturnValueOnce(pending.promise);
    mockGetJsonArray.mockResolvedValue([row({})]);
    const read = fetchStandards();
    setAccessPassSource(null);
    subscribeTestUser();
    pending.resolve(null);
    expect((await read).senior?.men).toMatchObject([{ a: 300 }]);
  });

  it("does not join or retry the previous account's pending pass request", async () => {
    const started = deferred<void>();
    const previousPass = deferred<null>();
    setAccessPassSource(() => {
      started.resolve();
      return previousPass.promise;
    });
    const previous = fetchStandards();
    await started.promise;
    subscribeTestUser();
    mockGetJsonArray.mockResolvedValueOnce([row({ standard_a: 292 })]);
    const current = fetchStandards();
    previousPass.resolve(null);
    await expect(previous).rejects.toThrow("Network request failed");
    expect((await current).senior?.men).toMatchObject([{ a: 292 }]);
    expect(mockGetJsonArray).toHaveBeenCalledTimes(1);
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
    expect(saveCopy).toHaveBeenCalledWith("@offline_cache/standards", standards, null);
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
    expect(saveCopy).not.toHaveBeenCalled();
  });

  it("shows an empty fresh answer but leaves the stored download untouched", async () => {
    readCopy.mockResolvedValue({ data: { u15: { men: [], women: [] }, youth: { men: [], women: [] }, junior: { men: [], women: [] }, senior: { men: [{ weightClass: "89kg", a: 300, b: 280 }], women: [] } }, lastSynced: 5 });
    mockGetJsonArray.mockResolvedValue([row({ age_category: "Masters" })]);

    await expect(fetchStandards()).resolves.toEqual({ u15: { men: [], women: [] }, youth: { men: [], women: [] }, junior: { men: [], women: [] }, senior: { men: [], women: [] } });
    expect(saveCopy).not.toHaveBeenCalled();
  });
});
