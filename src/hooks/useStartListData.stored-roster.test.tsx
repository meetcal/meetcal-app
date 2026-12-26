import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Updates from "expo-updates";

import { useSessionAthletes } from "@/hooks/useMeetAthletes";
import { useStartListData } from "@/hooks/useStartListData";
import { clearHttpValidatorCache } from "@/lib/api/revalidated-reads";
import { setApiTransportForTests } from "@/lib/api/transport";
import { saveMeetAthletes } from "@/lib/database/meet-data-saves";
import { fetchApiSchedule } from "@/lib/api/meets-api";
import { getSessionAthletesFromMeetCache } from "@/lib/database/session-roster-cache";
import { isNetworkAvailable } from "@/lib/networkUtils";
import { sessionsFromAthletes } from "@/lib/saved-sessions-list";
import { storeSchedule } from "@/test-support/stored-schedule";
import { fetchApiRosterTagged } from "@/test-support/promised";

jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: jest.fn(async () => true),
  onReconnect: jest.fn(() => () => {}),
  watchNetworkStatus: jest.fn(() => () => {}),
}));

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));

jest.mock("expo-updates", () => ({ __esModule: true, updateId: "fixed-update" }));

const MEET = "Cleared Session Open";
const TEN_MINUTES_MS = 10 * 60 * 1000;

const scheduleRow = (sessionId: number, startTime: string) => ({
  date: "2027-02-13",
  meet: MEET,
  platform: "Red",
  session_id: sessionId,
  start_time: startTime,
  weigh_in_time: "07:00:00",
  weight_class: "63",
});

const rosterRow = (memberId: string, name: string, session: number | null) => ({
  member_id: memberId,
  name,
  age: 25,
  club: "Club",
  wso: null,
  gender: "Women",
  weight_class: "63",
  entry_total: 180,
  adaptive: false,
  session_number: session,
  session_platform: session === null ? null : "Red",
  date: session === null ? null : "2027-02-13",
  start_time: session === null ? null : "09:00:00",
  weigh_in_time: session === null ? null : "07:00:00",
});

const PUBLISHED = {
  etag: '"v1"',
  rows: [rosterRow("1", "Avery Stone", 1), rosterRow("2", "Blake Ito", 1), rosterRow("3", "Casey Novak", 2)],
};
const REPUBLISHED = {
  etag: '"v2"',
  rows: [rosterRow("1", "Avery Stone", 1), rosterRow("2", "Blake Ito", null), rosterRow("3", "Casey Novak", null)],
};
const WITHOUT_CLEARED_SESSIONS = ["Avery Stone: 1", "Blake Ito: none", "Casey Novak: none"];
const WITH_CLEARED_SESSIONS = ["Avery Stone: 1", "Blake Ito: 1", "Casey Novak: 2"];

let served = PUBLISHED;
let wholeRostersSent = 0;
let startList!: ReturnType<typeof useStartListData>;
let sessionScreen!: ReturnType<typeof useSessionAthletes>;
let clock = 0;
let mounted: ReactTestRenderer[] = [];

function StartList() {
  startList = useStartListData(MEET);
  return null;
}

function SessionScreen({ session }: { session: number }) {
  sessionScreen = useSessionAthletes(MEET, session, "Red");
  return null;
}

async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 40; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  });
}

async function open(screen: React.ReactElement) {
  act(() => {
    mounted.push(create(screen));
  });
  await settle();
}

function closeAll() {
  const open = mounted;
  mounted = [];
  act(() => open.forEach((screen) => screen.unmount()));
}

async function reopenStartList() {
  closeAll();
  clock += TEN_MINUTES_MS;
  await open(<StartList />);
}

function relaunch() {
  closeAll();
  clearHttpValidatorCache();
}

const shown = () =>
  startList.athletes.map((athlete) => `${athlete.name}: ${athlete.session?.number ?? "none"}`);

const cachedNames = async (session: number) =>
  (await getSessionAthletesFromMeetCache(MEET, session, "Red")).map((athlete) => athlete.name);

beforeEach(async () => {
  await AsyncStorage.clear();
  clearHttpValidatorCache();
  jest.mocked(isNetworkAvailable).mockResolvedValue(true);
  served = PUBLISHED;
  wholeRostersSent = 0;
  clock = Date.UTC(2027, 1, 10);
  jest.spyOn(Date, "now").mockImplementation(() => clock);
  setApiTransportForTests(async ({ fn, args }) => {
    if (fn === "meets:schedule") {
      return { etag: '"s"', json: JSON.stringify([scheduleRow(1, "09:00:00"), scheduleRow(2, "11:00:00")]) };
    }
    if (fn !== "meets:athletesSessions") throw new Error(`unexpected ${fn}`);
    if (args.sessionNumber != null) {
      const rows = served.rows.filter((row) => row.session_number === args.sessionNumber);
      return { etag: null, json: JSON.stringify(rows) };
    }
    if (args.ifNoneMatch === served.etag) return { etag: served.etag };
    wholeRostersSent += 1;
    return { etag: served.etag, json: JSON.stringify(served.rows) };
  });
});

afterEach(() => {
  closeAll();
  setApiTransportForTests(null);
  jest.restoreAllMocks();
});

describe("a session the server cleared", () => {
  it("stays cleared on every later open, a relaunch and a pull to refresh", async () => {
    await open(<StartList />);
    expect(shown()).toEqual(WITH_CLEARED_SESSIONS);

    served = REPUBLISHED;
    await reopenStartList();
    expect(shown()).toEqual(WITHOUT_CLEARED_SESSIONS);
    await reopenStartList();
    expect(shown()).toEqual(WITHOUT_CLEARED_SESSIONS);

    relaunch();
    await reopenStartList();
    expect(shown()).toEqual(WITHOUT_CLEARED_SESSIONS);

    await act(async () => {
      await startList.refresh();
    });
    expect(shown()).toEqual(WITHOUT_CLEARED_SESSIONS);
    expect(
      sessionsFromAthletes(startList.athletes, MEET, startList.schedule).map((session) => session.athleteNames),
    ).toEqual([["Avery Stone"]]);
  });

  it("leaves the offline copy of each session, the one that lost its last lifter included", async () => {
    await open(<StartList />);
    await expect(cachedNames(1)).resolves.toEqual(["Avery Stone", "Blake Ito"]);
    await expect(cachedNames(2)).resolves.toEqual(["Casey Novak"]);

    served = REPUBLISHED;
    await reopenStartList();
    relaunch();

    await expect(cachedNames(1)).resolves.toEqual(["Avery Stone"]);
    await expect(cachedNames(2)).resolves.toEqual([]);
    await open(<SessionScreen session={2} />);
    expect(sessionScreen.athletes).toEqual([]);
  });
});

describe("a wrong copy an earlier version stored beside the current tag", () => {
  beforeEach(async () => {
    const published = await fetchApiRosterTagged(MEET, null);
    if (published.status !== "fresh") throw new Error("expected a whole roster");
    const runningUpdate = jest.replaceProperty(Updates, "updateId", "earlier-update");
    await storeSchedule(MEET, await fetchApiSchedule(MEET));
    await saveMeetAthletes(MEET, published.value, REPUBLISHED.etag);
    runningUpdate.restore();
    served = REPUBLISHED;
    wholeRostersSent = 0;
    relaunch();
  });

  it("still shows offline, then is read again once and corrected", async () => {
    jest.mocked(isNetworkAvailable).mockResolvedValue(false);
    await reopenStartList();
    expect(shown()).toEqual(WITH_CLEARED_SESSIONS);
    expect(wholeRostersSent).toBe(0);

    jest.mocked(isNetworkAvailable).mockResolvedValue(true);
    await reopenStartList();
    expect(shown()).toEqual(WITHOUT_CLEARED_SESSIONS);
    await expect(cachedNames(1)).resolves.toEqual(["Avery Stone"]);
    await expect(cachedNames(2)).resolves.toEqual([]);

    relaunch();
    await reopenStartList();
    expect(shown()).toEqual(WITHOUT_CLEARED_SESSIONS);
    expect(wholeRostersSent).toBe(1);
  });
});
