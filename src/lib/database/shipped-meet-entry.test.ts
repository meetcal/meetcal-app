import AsyncStorage from "@react-native-async-storage/async-storage";

import { getAllCachedLiftingResultsForAthlete } from "@/lib/database/athlete-history-store";
import { clearMeetData } from "@/lib/database/meet-data-clears";
import { getMeetData, getMeetSchedule } from "@/lib/database/meet-data-reads";
import { getMeetAthletesTag } from "@/lib/database/offline-store-index";
import { runningBundleIdentity } from "@/lib/database/persisted-tag";
import { storeSchedule } from "@/test-support/stored-schedule";
import type { Schedule } from "@/types/schedule";
import { getMeetLiftingResults } from "@/test-support/promised";

const MEET = "Shipped Meet";
const SCHEDULE: Schedule = [
  {
    date: "Saturday, June 20",
    fullDate: "2099-06-20",
    sessions: [
      { id: "1", number: 1, startTime: "9:00 AM", weighInTime: "7:00 AM", platforms: [{ platform: "Red", weightClass: "60kg" }] },
    ],
  },
];
const LIFTER = {
  memberId: "1",
  name: "Jane Doe",
  age: 25,
  club: "Club",
  gender: "Women",
  weightClass: "71kg",
  entryTotal: 200,
  adaptive: false,
};
const RESULT = { event_id: "e1", meet: MEET, date: "2099-06-20", name: "Jane Doe", total: 210 };

const SHIPPED_ENTRY = {
  schedule: null,
  scheduleKey: `meetcal_schedule_${MEET}`,
  athletesKey: `meetcal_athletes_${MEET}`,
  athletes: [],
  liftingResultsKey: `meetcal_lifting_results_${MEET}`,
  lastSyncTime: 2_000,
  athletesSyncedAt: 1_000,
  athletesTag: `${runningBundleIdentity()}\u0000"r1"`,
};

describe("a meet stored by a build that kept its keys in the index", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await AsyncStorage.setItem("meetcal_offline_store", JSON.stringify({ meets: { [MEET]: SHIPPED_ENTRY } }));
    await AsyncStorage.setItem(SHIPPED_ENTRY.scheduleKey, JSON.stringify(SCHEDULE));
    await AsyncStorage.setItem(SHIPPED_ENTRY.athletesKey, JSON.stringify([LIFTER]));
    await AsyncStorage.setItem(SHIPPED_ENTRY.liftingResultsKey, JSON.stringify([RESULT]));
  });

  it("reads the same schedule, roster and results", async () => {
    await expect(getMeetSchedule(MEET)).resolves.toEqual(SCHEDULE);
    await expect(getMeetData(MEET)).resolves.toEqual({
      schedule: SCHEDULE,
      athletes: [expect.objectContaining(LIFTER)],
      lastSyncTime: 2_000,
      athletesSyncedAt: 1_000,
    });
    await expect(getMeetLiftingResults(MEET)).resolves.toEqual([expect.objectContaining(RESULT)]);
    await expect(getAllCachedLiftingResultsForAthlete("Jane Doe")).resolves.toHaveLength(1);
  });

  it("keeps the roster's tag and sync time when a new schedule is stored", async () => {
    await storeSchedule(MEET, [{ ...SCHEDULE[0]!, fullDate: "2099-06-21" }]);

    await expect(getMeetAthletesTag(MEET)).resolves.toBe('"r1"');
    const stored = await getMeetData(MEET);
    expect(stored.athletesSyncedAt).toBe(1_000);
    expect(stored.lastSyncTime).toBeGreaterThan(2_000);
  });

  it("clears everything it stored", async () => {
    await clearMeetData(MEET);
    const left = await AsyncStorage.getAllKeys();
    expect(left.filter((key) => key.includes(MEET))).toEqual([]);
  });
});
