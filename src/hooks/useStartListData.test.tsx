import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { showToast } from "@/lib/toast";
import type { LiftResult } from "@/data/types/athletes";
import { getMeetData, getMeetSchedule } from "@/lib/database/meet-data-reads";
import { markMeetAthletesCurrent, saveMeetAthletes } from "@/lib/database/meet-data-saves";
import { getMeetAthletesTag } from "@/lib/database/offline-store-index";
import { fetchApiSchedule } from "@/lib/api/meets-api";
import { fetchAthletesWithSession, fetchRosterTagged } from "@/lib/database/queries";
import { isNetworkAvailable, onReconnect } from "@/lib/networkUtils";
import type { Schedule } from "@/types/schedule";
import { FRESH_SNAPSHOT_TTL_MS, isSnapshotFresh } from "@/lib/athletes";
import { rawStoredSchedule } from "@/test-support/stored-schedule";
import { useScheduleData } from "./useScheduleData";
import { useStartListData } from "./useStartListData";
import { flushEffects } from "@/test-support/async";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/lib/database/meet-data-reads", () => ({
  getMeetData: jest.fn(),
  getMeetSchedule: jest.fn(async () => []),
}));
jest.mock("@/lib/database/meet-data-saves", () => ({
  ...jest.requireActual("@/lib/database/meet-data-saves"),
  saveMeetAthletes: jest.fn(async () => {}),
  markMeetAthletesCurrent: jest.fn(async () => {}),
}));
jest.mock("@/lib/database/offline-store-index", () => ({
  ...jest.requireActual("@/lib/database/offline-store-index"),
  getMeetAthletesTag: jest.fn(async () => null),
}));
jest.mock("@/lib/database/queries", () => {
  const fetchAthletesWithSession = jest.fn();
  return {
    fetchAthletesWithSession,
    fetchRosterTagged: jest.fn(async (meet: string) => ({
      status: "fresh",
      value: await fetchAthletesWithSession(meet),
      tag: null,
    })),
  };
});
jest.mock("@/lib/api/meets-api", () => ({ fetchApiSchedule: jest.fn() }));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(),
  onReconnect: jest.fn(() => () => {}),
}));

const lifter = (name: string) => ({ name }) as unknown as LiftResult;
const day = (fullDate: string): Schedule[number] => ({
  date: fullDate,
  fullDate,
  sessions: [{ id: fullDate, number: 1, startTime: "", weighInTime: "", platforms: [] }],
});

const CACHED = { athletes: [lifter("Cached")], schedule: [day("2026-06-20")] };
const FRESH = { athletes: [lifter("Fresh")], schedule: [day("2026-06-21")] };

type StoredMeet = Awaited<ReturnType<typeof getMeetData>>;

function store(athletes: LiftResult[], schedule: Schedule, athletesSyncedAt: number) {
  jest.mocked(getMeetData).mockResolvedValue({ athletes, athletesSyncedAt } as StoredMeet);
  jest.mocked(getMeetSchedule).mockResolvedValue(schedule);
}

const cache = (athletesSyncedAt: number) => store(CACHED.athletes, CACHED.schedule, athletesSyncedAt);

let hook!: ReturnType<typeof useStartListData>;
function Harness({ meet }: { meet: string | null }) {
  const value = useStartListData(meet);
  React.useEffect(() => {
    hook = value;
  });
  return null;
}

let tree: ReactTestRenderer | undefined;
async function mount(meet: string | null = "Meet A") {
  act(() => {
    tree = create(<Harness meet={meet} />);
  });
  await flushEffects();
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.mocked(isNetworkAvailable).mockResolvedValue(true);
  jest.mocked(fetchAthletesWithSession).mockResolvedValue(FRESH.athletes);
  jest.mocked(fetchApiSchedule).mockResolvedValue(FRESH.schedule);
});

afterEach(() => {
  const mounted = tree;
  if (mounted) act(() => mounted.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

describe("isSnapshotFresh", () => {
  it("is fresh only for a roster written inside the TTL", () => {
    expect(isSnapshotFresh(0, 1000)).toBe(false);
    expect(isSnapshotFresh(1000, 1000 + FRESH_SNAPSHOT_TTL_MS - 1)).toBe(true);
    expect(isSnapshotFresh(1000, 1000 + FRESH_SNAPSHOT_TTL_MS)).toBe(false);
  });
});

describe("useStartListData", () => {
  it("says offline, and watches for the connection, when nothing is cached and there is no network", async () => {
    store([], [], 0);
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);
    await mount();
    expect(hook.athletes).toEqual([]);
    expect(hook.loadFailure).toBe("offline");
    expect(onReconnect).toHaveBeenCalled();
  });

  it("is still loading, not an empty list, until the first request for a meet with nothing stored answers", async () => {
    store([], [], 0);
    let answer: (athletes: LiftResult[]) => void = () => {};
    jest.mocked(fetchAthletesWithSession).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await mount();
    expect(hook.loading).toBe(true);
    await act(async () => answer(FRESH.athletes));
    await flushEffects();
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual(FRESH.athletes);
  });

  it("reports a failed roster request with nothing cached as an error, not an unpublished list", async () => {
    store([], [], 0);
    jest.mocked(fetchAthletesWithSession).mockRejectedValue(new Error("down"));
    await mount();
    expect(hook.loadFailure).toBe("error");
  });

  it("keeps the saved roster on screen when the API answers with an empty one", async () => {
    cache(0);
    jest.mocked(fetchAthletesWithSession).mockResolvedValue([]);
    await mount();
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.loadFailure).toBeNull();
    expect(saveMeetAthletes).not.toHaveBeenCalled();
  });

  it("revalidates the saved roster with its tag and keeps it on an unchanged answer", async () => {
    cache(0);
    jest.mocked(getMeetAthletesTag).mockResolvedValueOnce('"r1"');
    jest.mocked(fetchRosterTagged).mockResolvedValueOnce({ status: "unchanged", tag: '"r1"' });
    await mount();
    expect(fetchRosterTagged).toHaveBeenCalledWith("Meet A", '"r1"');
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(markMeetAthletesCurrent).toHaveBeenCalledWith("Meet A");
    expect(saveMeetAthletes).not.toHaveBeenCalled();
  });

  it("asks without a tag when no roster is saved", async () => {
    store([], [], 0);
    await mount();
    expect(getMeetAthletesTag).not.toHaveBeenCalled();
    expect(fetchRosterTagged).toHaveBeenCalledWith("Meet A", null);
  });

  it("serves a just-written snapshot without going to the network", async () => {
    cache(Date.now());
    await mount();
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(fetchAthletesWithSession).not.toHaveBeenCalled();
  });

  it("revalidates a stale snapshot and saves what came back", async () => {
    cache(Date.now() - FRESH_SNAPSHOT_TTL_MS - 1);
    await mount();
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(hook.schedule).toEqual(FRESH.schedule);
    expect(saveMeetAthletes).toHaveBeenCalledWith("Meet A", FRESH.athletes, null);
    expect(rawStoredSchedule("Meet A")).toEqual(FRESH.schedule);
  });

  it("keeps the cached half when only one fetch fails", async () => {
    cache(0);
    jest.mocked(fetchApiSchedule).mockRejectedValue(new Error("down"));
    await mount();
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(hook.schedule).toEqual(CACHED.schedule);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("tells the user when a pull-to-refresh cannot reach the network", async () => {
    cache(Date.now());
    await mount();
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);
    await act(async () => {
      await hook.refresh();
    });
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.refreshing).toBe(false);
  });

  it("tells the user when a pull-to-refresh gets the schedule but not the roster", async () => {
    cache(Date.now());
    await mount();
    jest.mocked(fetchAthletesWithSession).mockRejectedValue(new Error("timeout"));
    await act(async () => {
      await hook.refresh();
    });
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.schedule).toEqual(FRESH.schedule);
    expect(hook.refreshing).toBe(false);
  });

  it("hands a refreshed schedule to a Schedule tab that is already open", async () => {
    cache(Date.now());
    let scheduleTab: Schedule = [];
    const ScheduleTab = () => {
      const { schedule } = useScheduleData("Meet A");
      React.useEffect(() => {
        scheduleTab = schedule;
      }, [schedule]);
      return null;
    };
    jest.mocked(fetchApiSchedule).mockResolvedValue(CACHED.schedule);
    act(() => {
      tree = create(
        <>
          <ScheduleTab />
          <Harness meet="Meet A" />
        </>,
      );
    });
    await flushEffects();
    expect(scheduleTab).toEqual(CACHED.schedule);

    jest.mocked(fetchApiSchedule).mockResolvedValue(FRESH.schedule);
    await act(async () => {
      await hook.refresh();
    });

    expect(scheduleTab).toEqual(FRESH.schedule);
  });

  it("does not toast a pull-to-refresh whose roster arrived", async () => {
    cache(Date.now());
    await mount();
    jest.mocked(fetchApiSchedule).mockRejectedValue(new Error("down"));
    await act(async () => {
      await hook.refresh();
    });
    expect(showToast).not.toHaveBeenCalled();
    expect(hook.athletes).toEqual(FRESH.athletes);
  });

  it("does not let a slower load for the previous meet overwrite the new one", async () => {
    let resolveA!: (value: unknown) => void;
    jest
      .mocked(getMeetData)
      .mockImplementationOnce(() => new Promise((resolve) => (resolveA = resolve)) as never)
      .mockResolvedValue({
        athletes: [lifter("B")],
        athletesSyncedAt: Date.now(),
      } as StoredMeet);
    jest.mocked(getMeetSchedule).mockResolvedValue([day("2026-07-01")]);
    await mount("Meet A");
    act(() => tree?.update(<Harness meet="Meet B" />));
    await flushEffects();
    await act(async () => {
      resolveA({ athletes: [lifter("A")], athletesSyncedAt: Date.now() });
    });
    await flushEffects();
    expect(hook.athletes).toEqual([lifter("B")]);
  });

  it("shows nothing and stops loading with no meet", async () => {
    await mount(null);
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual([]);
    expect(getMeetData).not.toHaveBeenCalled();
  });
});
