import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { showToast } from "@/lib/toast";
import type { LiftResult } from "@/data/types/athletes";
import type { MeetName } from "@/data/types/meet";
import { storedMeetData, type MeetData } from "@/lib/database/meet-data-reads";
import { meetAthletesSaved, storedRosterCurrent } from "@/lib/database/meet-data-saves";
import { meetAthletesTag } from "@/lib/database/offline-store-index";
import { StorageFailed } from "@/lib/device-storage";
import { reading } from "@/lib/api/meetcal-api";
import { latestRoster } from "@/lib/database/queries";
import { onReconnect } from "@/lib/networkUtils";
import type { Schedule } from "@/types/schedule";
import { FRESH_SNAPSHOT_TTL_MS, isSnapshotFresh } from "@/lib/athletes";
import { rawStoredSchedule } from "@/test-support/stored-schedule";
import { useScheduleData } from "./useScheduleData";
import { useStartListData } from "./useStartListData";
import { deferred, flushEffects, flushPromises } from "@/test-support/async";
import { mockServerSchedule, mockStoredSchedule } from "@/test-support/mocked-schedules";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/lib/database/meet-data-reads", () => ({
  storedMeetData: jest.fn(),
  ...jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleReads,
}));
jest.mock("@/lib/database/meet-data-saves", () => ({
  ...jest.requireActual("@/lib/database/meet-data-saves"),
  meetAthletesSaved: jest.fn(),
  storedRosterCurrent: jest.fn(),
}));
jest.mock("@/lib/database/offline-store-index", () => ({
  ...jest.requireActual("@/lib/database/offline-store-index"),
  meetAthletesTag: jest.fn(),
}));
jest.mock("@/lib/database/queries", () => ({ latestRoster: jest.fn() }));
jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleRequests);
jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

const mockRoster = jest.fn<Promise<LiftResult[]>, [string]>();
const lifter = (name: string) => ({ name }) as unknown as LiftResult;
const day = (fullDate: string): Schedule[number] => ({
  date: fullDate,
  fullDate,
  sessions: [{ id: fullDate, number: 1, startTime: "", weighInTime: "", platforms: [] }],
});

const CACHED = { athletes: [lifter("Cached")], schedule: [day("2026-06-20")] };
const FRESH = { athletes: [lifter("Fresh")], schedule: [day("2026-06-21")] };

const stored = (athletes: LiftResult[], athletesSyncedAt: number): MeetData => ({
  athletes,
  athletesSyncedAt,
  schedule: null,
  hasPackage: false,
  lastSyncTime: athletesSyncedAt,
});

const rosterAsked = (meet: MeetName) =>
  Effect.promise(() =>
    mockRoster(meet).then(
      (value) => () => value,
      (error: unknown) => () => {
        throw error;
      },
    ),
  ).pipe(
    Effect.flatMap(reading),
    Effect.map((value) => ({ status: "fresh" as const, value, tag: null })),
  );

function store(athletes: LiftResult[], schedule: Schedule, athletesSyncedAt: number) {
  jest.mocked(storedMeetData).mockReturnValue(Effect.succeed(stored(athletes, athletesSyncedAt)));
  mockStoredSchedule.mockResolvedValue(schedule);
}

const cache = (athletesSyncedAt: number) => store(CACHED.athletes, CACHED.schedule, athletesSyncedAt);

let hook!: ReturnType<typeof useStartListData>;
let loadingShown: boolean[] = [];
function Harness({ meet }: { meet: string | null }) {
  const value = useStartListData(meet);
  React.useEffect(() => {
    hook = value;
    loadingShown.push(value.loading);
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
  loadingShown = [];
  await AsyncStorage.clear();
  jest.spyOn(console, "info").mockImplementation(() => {});
  mockIsNetworkAvailable.mockResolvedValue(true);
  jest.mocked(meetAthletesSaved).mockReturnValue(Effect.succeed(true));
  jest.mocked(storedRosterCurrent).mockReturnValue(Effect.void);
  jest.mocked(meetAthletesTag).mockReturnValue(Effect.succeed(null));
  jest.mocked(latestRoster).mockImplementation(rosterAsked);
  mockRoster.mockResolvedValue(FRESH.athletes);
  mockServerSchedule.mockResolvedValue(FRESH.schedule);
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
    mockIsNetworkAvailable.mockResolvedValue(false);
    await mount();
    expect(hook.athletes).toEqual([]);
    expect(hook.loadFailure).toBe("offline");
    expect(hook.loading).toBe(false);
    expect(onReconnect).toHaveBeenCalled();
  });

  it("is still loading, not an empty list, until the first request for a meet with nothing stored answers", async () => {
    store([], [], 0);
    let answer: (athletes: LiftResult[]) => void = () => {};
    mockRoster.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await mount();
    expect(loadingShown).not.toContain(false);
    await act(async () => answer(FRESH.athletes));
    await flushEffects();
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual(FRESH.athletes);
  });

  it("reports a failed roster request with nothing cached as an error, not an unpublished list", async () => {
    store([], [], 0);
    mockRoster.mockRejectedValue(new Error("down"));
    await mount();
    expect(hook.loadFailure).toBe("error");
  });

  it("keeps the saved roster on screen when the API answers with an empty one", async () => {
    cache(0);
    mockRoster.mockResolvedValue([]);
    await mount();
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.loadFailure).toBeNull();
    expect(meetAthletesSaved).not.toHaveBeenCalled();
  });

  it("revalidates the saved roster with its tag and keeps it on an unchanged answer", async () => {
    cache(0);
    jest.mocked(meetAthletesTag).mockReturnValueOnce(Effect.succeed('"r1"'));
    jest.mocked(latestRoster).mockReturnValueOnce(Effect.succeed({ status: "unchanged", tag: '"r1"' }));
    await mount();
    expect(latestRoster).toHaveBeenCalledWith("Meet A", '"r1"');
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(storedRosterCurrent).toHaveBeenCalledWith("Meet A");
    expect(meetAthletesSaved).not.toHaveBeenCalled();
  });

  it("asks without a tag when no roster is saved", async () => {
    store([], [], 0);
    await mount();
    expect(meetAthletesTag).not.toHaveBeenCalled();
    expect(latestRoster).toHaveBeenCalledWith("Meet A", null);
  });

  it("serves a just-written snapshot without going to the network", async () => {
    cache(Date.now());
    await mount();
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(mockRoster).not.toHaveBeenCalled();
  });

  it("revalidates a stale snapshot and saves what came back", async () => {
    cache(Date.now() - FRESH_SNAPSHOT_TTL_MS - 1);
    await mount();
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(hook.schedule).toEqual(FRESH.schedule);
    expect(meetAthletesSaved).toHaveBeenCalledWith("Meet A", FRESH.athletes, null);
    expect(rawStoredSchedule("Meet A")).toEqual(FRESH.schedule);
  });

  it("keeps the cached half when only one fetch fails", async () => {
    cache(0);
    mockServerSchedule.mockRejectedValue(new Error("down"));
    await mount();
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(hook.schedule).toEqual(CACHED.schedule);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("tells the user when a pull-to-refresh cannot reach the network", async () => {
    cache(Date.now());
    await mount();
    mockIsNetworkAvailable.mockResolvedValue(false);
    await act(async () => {
      hook.refresh();
      await flushPromises();
    });
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.refreshing).toBe(false);
  });

  it("tells the user when a pull-to-refresh gets the schedule but not the roster", async () => {
    cache(Date.now());
    await mount();
    mockRoster.mockRejectedValue(new Error("timeout"));
    await act(async () => {
      hook.refresh();
      await flushPromises();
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
    mockServerSchedule.mockResolvedValue(CACHED.schedule);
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

    mockServerSchedule.mockResolvedValue(FRESH.schedule);
    await act(async () => {
      hook.refresh();
      await flushPromises();
    });

    expect(scheduleTab).toEqual(FRESH.schedule);
  });

  it("does not toast a pull-to-refresh whose roster arrived", async () => {
    cache(Date.now());
    await mount();
    mockServerSchedule.mockRejectedValue(new Error("down"));
    await act(async () => {
      hook.refresh();
      await flushPromises();
    });
    expect(showToast).not.toHaveBeenCalled();
    expect(hook.athletes).toEqual(FRESH.athletes);
  });

  it("does not let a slower load for the previous meet overwrite the new one", async () => {
    const meetA = deferred<MeetData>();
    jest
      .mocked(storedMeetData)
      .mockReturnValueOnce(Effect.promise(() => meetA.promise))
      .mockReturnValue(Effect.succeed(stored([lifter("B")], Date.now())));
    mockStoredSchedule.mockResolvedValue([day("2026-07-01")]);
    await mount("Meet A");
    act(() => tree?.update(<Harness meet="Meet B" />));
    await flushEffects();
    await act(async () => {
      meetA.resolve(stored([lifter("A")], Date.now()));
    });
    await flushEffects();
    expect(hook.athletes).toEqual([lifter("B")]);
  });

  it("asks for a schedule that was never stored beside a just-written roster", async () => {
    store(CACHED.athletes, [], Date.now());
    await mount();
    expect(hook.schedule).toEqual(FRESH.schedule);
  });

  it("asks the server when nothing stored can be read", async () => {
    jest.mocked(storedMeetData).mockReturnValue(Effect.fail(new StorageFailed({ message: "damaged", cause: new Error("damaged") })));
    await mount();
    expect(latestRoster).toHaveBeenCalledWith("Meet A", null);
    expect(hook.athletes).toEqual(FRESH.athletes);
  });

  it("shows the saved roster when the stored schedule cannot be read", async () => {
    cache(0);
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockStoredSchedule.mockRejectedValue(new Error("damaged"));
    mockIsNetworkAvailable.mockResolvedValue(false);
    await mount();
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.schedule).toEqual([]);
    expect(warned).toHaveBeenCalledWith("Could not read the stored schedule", expect.anything());
  });

  it("shows the new roster when it could not be stored", async () => {
    cache(0);
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(meetAthletesSaved).mockReturnValue(Effect.fail(new StorageFailed({ message: "full", cause: new Error("full") })));
    await mount();
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(warned).toHaveBeenCalledWith("Could not store the roster", expect.anything());
  });

  it("neither toasts nor saves for a pull-to-refresh left behind by closing the screen", async () => {
    cache(Date.now());
    await mount();
    const roster = deferred<LiftResult[]>();
    mockRoster.mockReturnValue(roster.promise);
    act(() => hook.refresh());
    await flushEffects();
    expect(mockRoster).toHaveBeenCalledTimes(1);
    act(() => tree?.unmount());
    tree = undefined;
    roster.reject(new Error("timeout"));
    await flushEffects();
    expect(showToast).not.toHaveBeenCalled();
    expect(meetAthletesSaved).not.toHaveBeenCalled();
  });

  it("finishes storing a roster that arrived before the screen closed", async () => {
    cache(0);
    const disk = deferred<boolean>();
    const written = jest.fn();
    jest.mocked(meetAthletesSaved).mockReturnValue(Effect.promise(() => disk.promise).pipe(Effect.tap(() => Effect.sync(written))));
    await mount();
    expect(hook.athletes).toEqual(FRESH.athletes);
    act(() => tree?.unmount());
    tree = undefined;
    disk.resolve(true);
    await flushEffects();
    expect(written).toHaveBeenCalledTimes(1);
  });

  it("ends a pull-to-refresh that a reconnect replaced, and shows only the newer answer", async () => {
    store([], [], 0);
    mockIsNetworkAvailable.mockResolvedValue(false);
    await mount();
    const reconnected = jest.mocked(onReconnect).mock.calls.at(-1)?.[0];
    mockIsNetworkAvailable.mockResolvedValue(true);
    const pulled = deferred<LiftResult[]>();
    mockRoster.mockReturnValueOnce(pulled.promise);
    act(() => hook.refresh());
    await flushEffects();
    expect(hook.refreshing).toBe(true);
    act(() => reconnected?.());
    expect(hook.loading).toBe(true);
    expect(hook.loadFailure).toBeNull();
    await flushEffects();
    expect(hook.refreshing).toBe(false);
    await act(async () => pulled.resolve([lifter("Late")]));
    await flushEffects();
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(meetAthletesSaved).toHaveBeenCalledTimes(1);
  });

  it("asks the server, on opening and on a pull, when reading the stored roster hits a bug", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new TypeError("not a function");
    jest.mocked(storedMeetData).mockReturnValue(Effect.die(bug));
    await mount();
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual(FRESH.athletes);
    expect(reported).toHaveBeenCalledWith("Reading the stored roster hit a bug", bug);

    mockRoster.mockResolvedValue([lifter("Later")]);
    await act(async () => {
      hook.refresh();
      await flushPromises();
    });
    expect(hook.athletes).toEqual([lifter("Later")]);
  });

  it("says the load failed, and offers the retry, when asking for the roster hits a bug", async () => {
    store([], [], 0);
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new TypeError("not a function");
    jest.mocked(latestRoster).mockReturnValue(Effect.die(bug));
    await mount();
    expect(hook.loading).toBe(false);
    expect(hook.loadFailure).toBe("error");
    expect(hook.schedule).toEqual(FRESH.schedule);
    expect(reported).toHaveBeenCalledWith("Asking for the roster hit a bug", bug);
    expect(onReconnect).toHaveBeenCalled();
  });

  it.each([
    ["store the roster", () => jest.mocked(meetAthletesSaved).mockReturnValue(Effect.die(new TypeError("bug"))), "Could not store the roster"],
    [
      "mark it current",
      () => {
        jest.mocked(latestRoster).mockReturnValue(Effect.succeed({ status: "unchanged", tag: "t" }));
        jest.mocked(storedRosterCurrent).mockReturnValue(Effect.die(new TypeError("bug")));
      },
      "Could not mark the stored roster current",
    ],
  ])("reports a bug met while trying to %s in the background", async (_what, breakIt, message) => {
    cache(0);
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    breakIt();
    await mount();
    expect(hook.loading).toBe(false);
    expect(warned).toHaveBeenCalledWith(message, new TypeError("bug"));
  });

  it("tells the user, and stops the spinner, when a pull-to-refresh hits a bug", async () => {
    cache(Date.now());
    await mount();
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new TypeError("not a function");
    jest.mocked(latestRoster).mockReturnValue(Effect.die(bug));
    await act(async () => {
      hook.refresh();
      await flushPromises();
    });
    expect(reported).toHaveBeenCalledWith("Asking for the roster hit a bug", bug);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(hook.athletes).toEqual(CACHED.athletes);
    expect(hook.refreshing).toBe(false);
  });

  it("shows the schedule stored with the roster, even when a newer one reaches the launch copy first", async () => {
    store(CACHED.athletes, FRESH.schedule, Date.now());
    jest.mocked(storedMeetData).mockReturnValue(Effect.succeed({ ...stored(CACHED.athletes, Date.now()), schedule: CACHED.schedule, hasPackage: true }));
    await mount();
    expect(hook).toMatchObject({ athletes: CACHED.athletes, schedule: CACHED.schedule, loading: false });
  });

  it.each([
    ["the new rows", () => FRESH.athletes, FRESH],
    ["the stored rows when the server has no roster", () => [], CACHED],
  ])("shows %s, and stores nothing, when it cannot tell whether the meet is saved offline", async (_case, roster, expected) => {
    mockRoster.mockResolvedValue(roster());
    cache(0);
    const readItem = jest.mocked(AsyncStorage.getItem).getMockImplementation()!;
    jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
      if (key === "meetcal_explicit_meet_downloads") throw new Error("disk");
      return readItem(key);
    });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await mount();
      expect(hook).toMatchObject({ ...expected, loading: false });
      expect(meetAthletesSaved).not.toHaveBeenCalled();
      expect(rawStoredSchedule("Meet A")).toBeNull();
    } finally {
      jest.mocked(AsyncStorage.getItem).mockImplementation(readItem);
    }
  });

  it("shows nothing and stops loading with no meet", async () => {
    await mount(null);
    expect(hook.loading).toBe(false);
    expect(hook.athletes).toEqual([]);
    expect(storedMeetData).not.toHaveBeenCalled();
  });
});
