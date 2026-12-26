import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/lib/api/transport";
import { qualifyingTotalsResource } from "@/lib/database/fetch-qualifying-totals";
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

const fetchQualifyingTotals = async () => (await promised(qualifyingTotalsResource.revalidate())).data;

const row = (overrides: Record<string, unknown>) => ({
  event_name: "Nationals",
  age_category: "Senior",
  gender: "Men",
  weight_class: "89kg",
  qualifying_total: 300,
  ...overrides,
});

describe("qualifyingTotalsResource", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    saveCopy.mockImplementation(async (_key: string, data: unknown) => ({
      data,
      lastSynced: 1,
    }));
    readCopy.mockResolvedValue(null);
  });

  it("drops malformed rows instead of failing the whole payload", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({}),
      row({ gender: "Women", weight_class: "71kg", qualifying_total: 210 }),
      row({ gender: "M" }),
      row({ gender: null }),
      row({ qualifying_total: "300" }),
      row({ event_name: null }),
      row({ age_category: 12 }),
      row({ weight_class: undefined }),
      null,
      "row",
    ]);

    const totals = await fetchQualifyingTotals();

    expect(totals).toEqual({
      Nationals: {
        Senior: { Men: { "89kg": 300 }, Women: { "71kg": 210 } },
      },
    });
    expect(saveCopy).toHaveBeenCalledWith(
      "@offline_cache/qualifying_totals",
      totals,
      null,
    );
  });

  it("rejects when the API fails, leaving the cached copy to the screen", async () => {
    mockGetJsonArray.mockRejectedValue(new Error("down"));
    await expect(fetchQualifyingTotals()).rejects.toThrow("down");
    expect(saveCopy).not.toHaveBeenCalled();
  });

  it("shows an empty fresh answer but leaves the stored download untouched", async () => {
    readCopy.mockResolvedValue({ data: { Nationals: { Senior: { Men: { "89kg": 300 }, Women: {} } } }, lastSynced: 5 });
    mockGetJsonArray.mockResolvedValue([]);

    await expect(fetchQualifyingTotals()).resolves.toEqual({});
    expect(saveCopy).not.toHaveBeenCalled();
  });
});
