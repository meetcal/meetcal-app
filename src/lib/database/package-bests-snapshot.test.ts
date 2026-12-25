import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MeetName } from "@/data/types/meet";
import { namesWithChangedPackageData, readPackageBestsSnapshot, writePackageBestsSnapshot } from "@/lib/database/package-bests-snapshot";
import { savePackageEtag } from "@/lib/database/package-etags";

describe("saving a meet's year bests after a failed read", () => {
  const first = "Meet A" as MeetName;
  const second = "Meet B" as MeetName;
  const yearBests = { Lifter: { snatch_best: 90, cj_best: 110, total: 200 } };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(["@meet_package_etag_v1", "@meet_package_year_bests_v1"])("keeps the other meets' bests when %s cannot be read", async (unreadable) => {
    await AsyncStorage.clear();
    await savePackageEtag(first, "one");
    await writePackageBestsSnapshot(first, yearBests);
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation();
    getItem.mockImplementation(async (key: string) => {
      if (key === unreadable) throw new Error("disk");
      return read?.(key) ?? null;
    });

    await writePackageBestsSnapshot(second, yearBests);
    getItem.mockImplementation(read);
    await expect(readPackageBestsSnapshot(first)).resolves.toEqual({ lifter: { bests: yearBests.Lifter } });
  });
});

describe("namesWithChangedPackageData", () => {
  const row = (name: string, total: number) => ({ name, date: "2026-10-10", total }) as any;
  const bests = (total: number) => ({ snatch_best: 90, cj_best: total - 90, total });

  it("names athletes with new, changed or removed result rows and changed year bests", () => {
    const changed = namesWithChangedPackageData({
      results: [row("Same", 200), row("Changed", 190), row("New", 150)],
      storedResults: [row("Same", 200), row("Changed", 180), row("Removed", 170)],
      yearBests: { "Same Best": bests(200), "New Best": bests(210) },
      storedBests: { "same best": { bests: bests(200) }, "New Best": { bests: bests(205) } },
    });
    expect([...changed].sort()).toEqual(["changed", "new", "new best", "removed"]);
  });

  it("ignores a best that only left the window", () => {
    const changed = namesWithChangedPackageData({
      results: [],
      storedResults: [],
      yearBests: {},
      storedBests: { Gone: { bests: bests(200) } },
    });
    expect(changed.size).toBe(0);
  });
});
