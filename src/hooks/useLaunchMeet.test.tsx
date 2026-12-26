import AsyncStorage from "@react-native-async-storage/async-storage";

import type { Meet } from "@/data/types/meet";
import { useLaunchMeet } from "@/hooks/useLaunchMeet";
import { deferred, flushEffects } from "@/test-support/async";
import { makeMeet } from "@/test-support/meets";
import { renderHook } from "@/test-support/render";
import { clearStorage, holdNextRead, isStored, storedItem, storedJson, storeItem } from "@/test-support/stored";

const mockLookUp = jest.fn<Promise<Meet | null>, [string]>();
const mockPrimeScheduleCache = jest.fn((_meet: string) => undefined);
jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetsRequests(async () => [], (name) => mockLookUp(name)));
jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => null));
jest.mock("@/lib/database/schedule-resource", () => ({
  primeScheduleCache: (meet: string) => mockPrimeScheduleCache(meet),
  primeScheduleFetch: () => undefined,
}));

type List = Parameters<typeof useLaunchMeet>[0]["list"];

const NAME_KEY = "@selected_meet";
const DETAILS_KEY = "@selected_meet_details";
const bug = new TypeError("not a function");
const picked = makeMeet("Picked Meet");
const listed = makeMeet("Listed Meet");
const stored = makeMeet("Stored Meet");
const corrected: Meet = { ...stored, venueMapPdfUrl: "https://example.com/map.pdf" };

const WAITING: List = { data: [], source: null, isInitialLoading: true, nothingStored: false };
const NOTHING_STORED: List = { ...WAITING, nothingStored: true };
const cached = (...data: Meet[]): List => ({ data, source: "cache", isInitialLoading: false, nothingStored: false });
const fresh = (...data: Meet[]): List => ({ ...cached(...data), source: "network" });

function launch(list: List, shown: Meet | null = null) {
  const shownMeet = { current: shown };
  const show = (meet: Meet) => {
    shownMeet.current = meet;
  };
  const openMeet = jest.fn(show);
  const updateShownDetails = jest.fn(show);
  const using = (given: List) => () => useLaunchMeet({ list: given, shownMeet, openMeet, updateShownDetails });
  const hook = renderHook(using(list));
  return { hook, shownMeet, openMeet, updateShownDetails, give: (next: List) => hook.rerender(using(next)) };
}

let logged: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-06-01T18:00:00Z") });
  clearStorage();
  storeItem(NAME_KEY, stored.name);
  mockLookUp.mockReset().mockResolvedValue(null);
  mockPrimeScheduleCache.mockReset();
  logged = jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  logged.mockRestore();
  jest.useRealTimers();
});

describe("reading the stored meet", () => {
  it("reads the name and the details at once, before any list is there", async () => {
    const release = holdNextRead();
    jest.mocked(AsyncStorage.getItem).mockClear();
    launch(WAITING);
    expect(jest.mocked(AsyncStorage.getItem).mock.calls).toEqual([[NAME_KEY], [DETAILS_KEY]]);

    release();
    await flushEffects();
    expect(mockPrimeScheduleCache).toHaveBeenCalledWith(stored.name);
  });

  it("opens the first listed meet, and logs why, when the stored details cannot be read", async () => {
    const disk = new Error("disk");
    const read = jest.mocked(AsyncStorage.getItem).getMockImplementation()!;
    jest.mocked(AsyncStorage.getItem).mockImplementationOnce(read).mockRejectedValueOnce(disk);
    const { openMeet } = launch(cached(listed, stored));
    await flushEffects();
    expect(openMeet.mock.calls).toEqual([[listed]]);
    expect(logged).toHaveBeenCalledWith("Error reading the stored meet:", disk);
  });

  it("opens the first listed meet, and logs why, when a bug stops the read", async () => {
    mockPrimeScheduleCache.mockImplementationOnce(() => {
      throw bug;
    });
    const { openMeet } = launch(cached(listed, stored));
    await flushEffects();
    expect(openMeet.mock.calls).toEqual([[listed]]);
    expect(logged).toHaveBeenCalledWith("Error reading the stored meet:", bug);
  });
});

describe("a meet the user picks while the launch works", () => {
  it.each([
    ["a list is there", cached(stored)],
    ["no list is there", NOTHING_STORED],
  ])("is left alone, with no lookup, when the stored meet is still being read and %s", async (_case, list) => {
    const release = holdNextRead();
    const { shownMeet, openMeet } = launch(list);
    await flushEffects();
    shownMeet.current = picked;
    release();
    await flushEffects();
    expect(openMeet).not.toHaveBeenCalled();
    expect(mockLookUp).not.toHaveBeenCalled();
  });

  it("stays stored when the lookup before any list then finds the old meet", async () => {
    const lookup = deferred<Meet | null>();
    mockLookUp.mockReturnValue(lookup.promise);
    const { hook, shownMeet, openMeet } = launch(NOTHING_STORED);
    await flushEffects();
    shownMeet.current = picked;
    lookup.resolve(stored);
    await flushEffects();
    expect(openMeet).not.toHaveBeenCalled();
    expect(isStored(DETAILS_KEY)).toBe(false);
    expect(hook.current.isLoading).toBe(true);
  });

  it.each([
    ["nothing was shown", null, cached(listed)],
    ["another meet was shown", stored, fresh(listed)],
  ])("stays stored when the lookup says the old meet is gone and %s", async (_case, shown, list) => {
    const lookup = deferred<Meet | null>();
    mockLookUp.mockReturnValue(lookup.promise);
    const launched = launch(shown ? cached(shown) : list);
    await flushEffects();
    if (shown) {
      launched.give(list);
      await flushEffects();
    }
    expect(mockLookUp).toHaveBeenCalledTimes(1);
    launched.openMeet.mockClear();

    launched.shownMeet.current = picked;
    storeItem(NAME_KEY, picked.name);
    lookup.resolve(null);
    await flushEffects();
    expect(storedItem(NAME_KEY)).toBe(picked.name);
    expect(launched.openMeet).not.toHaveBeenCalled();
  });

  it("is left alone when it comes while the old meet is being forgotten", async () => {
    const removal = deferred<void>();
    jest.mocked(AsyncStorage.removeMany).mockImplementationOnce(() => removal.promise);
    const { shownMeet, openMeet } = launch(cached(listed));
    await flushEffects();
    shownMeet.current = picked;
    removal.resolve();
    await flushEffects();
    expect(openMeet).not.toHaveBeenCalled();
  });

  it("does not take the details a fresh list has for the meet shown before", async () => {
    const { shownMeet, updateShownDetails, give } = launch(cached(stored));
    await flushEffects();
    const release = holdNextRead();
    give(fresh(corrected));
    await flushEffects();
    shownMeet.current = picked;
    release();
    await flushEffects();
    expect(updateShownDetails).not.toHaveBeenCalled();
  });

  it("does not take older details from the stored list", async () => {
    const { updateShownDetails } = launch(cached(stored), corrected);
    await flushEffects();
    expect(updateShownDetails).not.toHaveBeenCalled();
  });
});

describe("a stored meet that is not in the list", () => {
  it("is looked up once when a fresh list arrives during its lookup", async () => {
    const lookup = deferred<Meet | null>();
    mockLookUp.mockReturnValue(lookup.promise);
    const { openMeet, give } = launch(cached(listed));
    await flushEffects();
    give(fresh(listed));
    await flushEffects();
    expect(mockLookUp).toHaveBeenCalledTimes(1);

    lookup.resolve(stored);
    await flushEffects();
    expect(openMeet.mock.calls).toEqual([[stored]]);
  });

  it("is forgotten without asking again when the lookup before any list said it is gone", async () => {
    const { openMeet, give } = launch(NOTHING_STORED);
    await flushEffects();
    give(fresh(listed));
    await flushEffects();
    expect(mockLookUp).toHaveBeenCalledTimes(1);
    expect(openMeet.mock.calls).toEqual([[listed]]);
    expect(isStored(NAME_KEY)).toBe(false);
  });

  it("opens from its stored details when a bug stops the lookup", async () => {
    storeItem(DETAILS_KEY, JSON.stringify(stored));
    mockLookUp.mockResolvedValue(
      Object.defineProperty({ ...stored }, "dates", {
        get: () => {
          throw bug;
        },
      }),
    );
    const { openMeet } = launch(cached(listed));
    await flushEffects();
    expect(openMeet.mock.calls).toEqual([[expect.objectContaining({ name: stored.name, dates: stored.dates })]]);
  });
});

it("stores the details a fresh list corrected for the meet shown", async () => {
  storeItem(DETAILS_KEY, JSON.stringify(stored));
  const { updateShownDetails, give } = launch(cached(stored));
  await flushEffects();
  give(fresh(corrected));
  await flushEffects();
  expect(updateShownDetails.mock.calls).toEqual([[corrected]]);
  expect(storedJson(DETAILS_KEY)).toMatchObject({ venueMapPdfUrl: corrected.venueMapPdfUrl });
});

it.each([
  ["Error choosing the meet to show:", cached(stored)],
  ["Error opening the stored meet before the meets list:", NOTHING_STORED],
])("logs a bug as '%s' and stops loading", async (message, list) => {
  mockLookUp.mockResolvedValue(stored);
  const { hook, openMeet } = launch(WAITING);
  openMeet.mockImplementation(() => {
    throw bug;
  });
  hook.rerender(() => useLaunchMeet({ list, shownMeet: { current: null }, openMeet, updateShownDetails: openMeet }));
  await flushEffects();
  expect(logged).toHaveBeenCalledWith(message, bug);
  expect(hook.current.isLoading).toBe(false);
});
