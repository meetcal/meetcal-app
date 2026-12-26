import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/lib/api/transport";
import { intlRankingsResource } from "@/lib/database/fetchIntlRankings";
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

const fetchIntlRankings = async () => (await promised(intlRankingsResource.revalidate())).data;

const row = (overrides: Record<string, unknown>) => ({
  meet: "Worlds",
  ranking: 1,
  name: "Athlete A",
  weight_class: "89kg",
  total: 380,
  percent_a: 101.5,
  gender: "Men",
  age_category: "Senior",
  ...overrides,
});

describe("fetchIntlRankings", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    saveCopy.mockImplementation(async (_key: string, data: unknown) => ({
      data,
      lastSynced: 1,
    }));
    readCopy.mockResolvedValue(null);
  });

  it("maps complete rows and drops incomplete ones", async () => {
    mockGetJsonArray.mockResolvedValue([
      row({}),
      row({ name: null }),
      row({ meet: "" }),
      row({ ranking: null }),
      row({ total: null }),
      row({ percent_a: null }),
      row({ gender: null }),
      row({ age_category: null }),
      row({ weight_class: null }),
      row({ gender: "Mixed" }),
      row({ age_category: "Masters" }),
      row({ total: "380" }),
      null,
    ]);

    await expect(fetchIntlRankings()).resolves.toEqual([
      {
        meet: "Worlds",
        ranking: 1,
        name: "Athlete A",
        weightClass: "89kg",
        total: 380,
        percentA: 101.5,
        gender: "Men",
        ageCategory: "Senior",
      },
    ]);
    expect(saveCopy).toHaveBeenCalledTimes(1);
  });

  it("rejects when the API fails instead of reporting fresh data", async () => {
    mockGetJsonArray.mockRejectedValue(new Error("down"));
    await expect(fetchIntlRankings()).rejects.toThrow("down");
    expect(saveCopy).not.toHaveBeenCalled();
  });

  it("shows an empty fresh answer but leaves the stored download untouched", async () => {
    readCopy.mockResolvedValue({ data: [{ meet: "Worlds", ranking: 1, name: "Athlete A", weightClass: "89kg", total: 380, percentA: 101.5, gender: "Men", ageCategory: "Senior" }], lastSynced: 5 });
    mockGetJsonArray.mockResolvedValue([row({ gender: "Mixed" })]);

    await expect(fetchIntlRankings()).resolves.toEqual([]);
    expect(saveCopy).not.toHaveBeenCalled();
  });
});
