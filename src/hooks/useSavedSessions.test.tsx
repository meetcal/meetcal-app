import { MAX_SAVED_SESSION_ATHLETE_NAMES } from "../../convex/lib/requestLimits";
import React, { useMemo } from "react";
import { act, create } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, type AppStateStatus } from "react-native";
import { SIGN_IN_GRACE_MS, useSavedSessions } from "@/hooks/useSavedSessions";
import { localUserDataCleared } from "@/lib/account-deletion";
import { deviceAgeKnown } from "@/lib/known-age";
import { clearAccountDeleted } from "@/lib/deleted-accounts";
import { NOTIFICATION_ENABLED_KEY } from "@/utils/notifications";
import { remindersSet } from "@/lib/reminder-preference";
import { promised } from "@/test-support/promising";
import { mockCancelNotification, mockListScheduled, mockScheduleNotification } from "@/test-support/mocked-notifications";
import { mockDeleteSavedSession, mockDeleteSavedSessions, mockFetchSavedSessions, mockPutSavedSession } from "@/test-support/mocked-saved-sessions-api";
import { mockFetchUserPreferences } from "@/test-support/mocked-user-preferences";
import { MeetCalApiError } from "@/lib/api/meetcal-api";
import { clearMeetConfigCache } from "@/data/meets/config";
import { mockFetchMeetByName } from "@/test-support/mocked-known-meet";
import { clearSavedWidget, syncSavedWidget } from "@/utils/savedWidget";
import { reindexAppEntities } from "@/utils/appIntents";
import { countPendingWrites, getSavedSessionsOutboxKey } from "@/lib/saved-sessions-outbox";
import { promisedSavedSessions } from "@/test-support/promised-saved-sessions";
import { flushOutbox, markSessionPut, readOutbox } from "@/test-support/promised-outbox";
import { MAX_RECONCILE_FETCHES } from "@/lib/saved-sessions-load";
import { getSessionEditTimesKey, hasEditSince } from "@/lib/session-edit-times";
import { readSessionEditTimes } from "@/test-support/promised";
import type { LiftResult } from "@/data/types/athletes";
import type { Schedule } from "@/types/schedule";
import { itemAt } from "@/test-support/checked-access";
import { dropAndRestoreConnection, setConnected } from "@/test-support/network";
import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import { deferred, flushEffects } from "@/test-support/async";
import { mockServerSchedule, mockStoredSchedule } from "@/test-support/mocked-schedules";
import { requireSavedSessionWhen } from "../../convex/users";

let mockClerkUser: { id: string } | null = null;
let mockClerkLoaded = false;
const mockGetToken = jest.fn<Promise<string | null>, []>(async () => null);

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub })}.sig`;
}
const TOKEN = jwtFor("user_1");
const WRITE_REVISION = { device: expect.any(String), rev: expect.any(Number), ackThrough: expect.any(Number) };

jest.mock("@clerk/expo", () => ({
  useUser: () => ({ user: mockClerkUser, isLoaded: mockClerkLoaded }),
  useAuth: () => ({ getToken: mockGetToken }),
}));

jest.mock("@/lib/networkUtils", () => {
  const { onNetworkResolved, onReconnect } = jest.requireActual<typeof import("@/lib/networkUtils")>("@/lib/networkUtils");
  return {
    ...jest.requireActual("@/test-support/mocked-network"),
    onNetworkResolved,
    onReconnect: (listener: () => void) => onReconnect(listener, { jitter: false }),
  };
});

let mockIsSubscribed: boolean | null = true;
let mockConfirmedIsSubscribed: boolean | null = true;
let mockConfirmedFor = "user_1";
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({
    isSubscribed: mockIsSubscribed,
    confirmedEntitlement:
      mockConfirmedIsSubscribed === null
        ? null
        : { appUserId: mockConfirmedFor, isSubscribed: mockConfirmedIsSubscribed },
  }),
}));

let mockSelectedMeetSchedule: unknown[] = [];
jest.mock("@/hooks/useScheduleData", () => ({
  useScheduleData: (meet: string | null) => ({
    schedule: meet ? mockSelectedMeetSchedule : [],
    isLoading: false,
  }),
}));

let mockSelectedMeet: string | null = null;
let mockIsLoadingMeets = false;
let mockIsResolvingStoredMeet = false;
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    selectedMeet: mockSelectedMeet,
    isLoading: mockIsLoadingMeets,
    isResolvingStoredMeet: mockIsResolvingStoredMeet,
  }),
}));

jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleRequests);

jest.mock("@/lib/database/meet-data-reads", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleReads);

jest.mock("@/lib/authCache", () =>
  jest.requireActual<typeof import("@/test-support/mocked-auth-hint")>("@/test-support/mocked-auth-hint").mockedAuthHint({
    isSignedIn: true,
    userId: "user_1",
    timestamp: Date.now(),
  }),
);

jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));

jest.mock("@/utils/savedWidget", () => ({
  syncSavedWidget: jest.fn(),
  clearSavedWidget: jest.fn(),
}));

jest.mock("@/utils/appIntents", () => ({ reindexAppEntities: jest.fn() }));

jest.mock("expo-notifications", () => ({ getPermissionsAsync: async () => ({ status: "granted" }) }));
jest.mock("@/utils/watchBridge", () => ({ hasWatchBridge: () => true }));

jest.mock("@/utils/notifications", () => jest.requireActual<typeof import("@/test-support/mocked-notifications")>("@/test-support/mocked-notifications").mockedNotifications);

jest.mock("@/lib/database/meets-fetch", () => jest.requireActual<typeof import("@/test-support/mocked-known-meet")>("@/test-support/mocked-known-meet").mockedKnownMeet);
mockFetchMeetByName.mockImplementation((async () => ({ time: { timeZoneIdentifier: "America/New_York" } })) as never);

jest.mock("@/lib/api/saved-sessions-api", () => jest.requireActual<typeof import("@/test-support/mocked-saved-sessions-api")>("@/test-support/mocked-saved-sessions-api").mockedSavedSessionsApi);
jest.mock("@/lib/api/user-preferences-api", () => jest.requireActual<typeof import("@/test-support/mocked-user-preferences")>("@/test-support/mocked-user-preferences").mockedUserPreferencesApi);
jest.mock("@/lib/api/server-clock", () => ({
  serverClockRefreshed: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").sync(() => ({ skewMs: 0, sampledAt: Date.now() })),
  getServerClockSample: () => null,
  MAX_PLAUSIBLE_CLOCK_SKEW_MS: 15 * 60 * 1000,
}));

beforeEach(() => {
  clearMeetConfigCache();
  mockClerkLoaded = false;
  mockIsNetworkAvailable.mockResolvedValue(true);
  mockIsSubscribed = true;
  mockConfirmedIsSubscribed = true;
  mockConfirmedFor = "user_1";
  mockSelectedMeetSchedule = [];
  mockListScheduled.mockResolvedValue([]);
});

const SCHEDULE: Schedule = [
  {
    date: "June 20, 2099",
    fullDate: "2099-06-20",
    sessions: [1, 2, 3].map((number) => ({
      id: `Test Meet-${number}`,
      number,
      startTime: "10:00 AM",
      weighInTime: "8:00 AM",
      platforms: [
        {
          platform: "Red",
          weightClass: "71kg",
          platformStartTime: "10:00 AM",
        },
      ],
    })),
  },
] as unknown as Schedule;

const ATHLETES: LiftResult[] = [1, 2, 3].map((number) => ({
  memberId: String(number),
  name: `Athlete ${number}`,
  age: 25,
  club: "Club",
  gender: "Women",
  weightClass: "71kg",
  entryTotal: 200,
  adaptive: false,
  session: { number, platform: "Red" },
})) as unknown as LiftResult[];

type Hook = ReturnType<typeof promisedSavedSessions>;

const mountedRenderers: ReturnType<typeof create>[] = [];
afterEach(async () => {
  const renderers = mountedRenderers.splice(0);
  await act(async () => {
    for (const renderer of renderers) renderer.unmount();
  });
});

async function mountHook(): Promise<{
  current: Hook;
  renders: number;
  rerender: () => Promise<void>;
}> {
  const ref = {
    current: null as unknown as Hook,
    renders: 0,
    rerender: async () => {},
  };
  function Harness() {
    const shown = useSavedSessions();
    ref.current = useMemo(() => promisedSavedSessions(shown), [shown]);
    ref.renders += 1;
    return null;
  }
  let renderer: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<Harness />);
  });
  mountedRenderers.push(renderer!);
  ref.rerender = async () => {
    await act(async () => {
      renderer.update(<Harness />);
    });
    await flushEffects();
  };
  await flushEffects();
  return ref;
}

const SESSION_KEY = "@saved_sessions_user_1";

function makeSession(id: string, overrides: Partial<Hook["savedSessions"][number]> = {}) {
  return {
    id,
    meet: "Test Meet" as never,
    sessionNumber: 1,
    platform: "Red",
    weightClass: "71kg",
    startTime: "10:00 AM",
    weighInTime: "8:00 AM",
    date: "2099-06-20",
    ...overrides,
  };
}

const STARTED = { date: "2000-01-01" };

function apiRow(id: string) {
  return {
    session_id: id,
    meet: "Test Meet",
    session_number: 1,
    platform: "Red",
    weight_class: "71kg",
    start_time: "10:00 AM",
    date: "2099-06-20",
    notes: null,
    athlete_names: [],
    updated_at: 1,
  };
}

function leaveNextWriteUnconfirmed({ lands, failedReads = 3 }: { lands: boolean; failedReads?: number }) {
  const write = jest.mocked(AsyncStorage.setItem);
  const original = write.getMockImplementation()!;
  write.mockImplementationOnce(async (key, value) => {
    if (lands) await original(key, value);
    const error = new Error("storage unavailable");
    for (let i = 0; i < failedReads; i += 1) jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(error);
    throw error;
  });
}

function answerFromStoredRows() {
  const rows = new Map<string, ReturnType<typeof apiRow>>();
  mockFetchSavedSessions.mockImplementation(async () => [...rows.values()]);
  mockPutSavedSession.mockImplementation(async (_token, id, { date }) => {
    rows.set(id, { ...apiRow(id), date: date ?? "" });
    return { session_id: id, updated_at: 1 };
  });
  mockDeleteSavedSession.mockImplementation(async (_token, id) => ({ deleted: rows.delete(id) }));
  return rows;
}

describe("saveAllFromAthletes", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    mockServerSchedule.mockResolvedValue(SCHEDULE);
  });

  it("fetches the meet schedule once for the whole batch", async () => {
    const hook = await mountHook();

    let result = { total: 0, saved: 0 };
    await act(async () => {
      result = await hook.current.saveAllFromAthletes(
        ATHLETES,
        "Test Meet" as never,
      );
    });

    expect(mockServerSchedule).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ total: 3, saved: 3 });
    expect(hook.current.savedSessions).toHaveLength(3);
  });

  it("does not fetch at all when the caller supplies the schedule", async () => {
    const hook = await mountHook();

    await act(async () => {
      await hook.current.saveAllFromAthletes(
        ATHLETES,
        "Test Meet" as never,
        SCHEDULE,
      );
    });

    expect(mockServerSchedule).not.toHaveBeenCalled();
    expect(hook.current.savedSessions).toHaveLength(3);
  });

  it("does not fetch the schedule for a single save", async () => {
    const hook = await mountHook();

    await act(async () => {
      await hook.current.saveSession(makeSession("Test Meet-1-Red"));
    });

    expect(mockServerSchedule).not.toHaveBeenCalled();
  });

  it("withdraws the watch owner when a signed-in account becomes blocked", async () => {
    mockClerkUser = { id: "user_1" };
    mockClerkLoaded = true;
    mockGetToken.mockResolvedValue(TOKEN);
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test Meet-1-Red")]);
    const hook = await mountHook();
    expect(hook.current.userId).toBe("user_1");
    try {
      await act(async () => deviceAgeKnown("under13"));
      expect(hook.current).toMatchObject({ userId: null, isUserConfirmed: true, savedSessions: [] });
    } finally {
      await act(async () => deviceAgeKnown(null));
    }
  });

  it("records the whole batch in one write and sends it in one flush", async () => {
    mockClerkUser = { id: "user_1" };
    mockGetToken.mockResolvedValue(TOKEN);
    mockFetchSavedSessions.mockResolvedValue([]);
    const hook = await mountHook();
    const setItem = AsyncStorage.setItem as jest.MockedFunction<typeof AsyncStorage.setItem>;
    setItem.mockClear();
    mockGetToken.mockClear();

    await act(async () => {
      await hook.current.saveAllFromAthletes(ATHLETES, "Test Meet" as never, SCHEDULE);
    });

    expect(setItem.mock.calls.filter(([key]) => key === SESSION_KEY)).toHaveLength(1);
    expect(mockPutSavedSession).toHaveBeenCalledTimes(3);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("schedules a reminder for every saved session once the batch is published", async () => {
    const hook = await mountHook();

    await act(async () => {
      await hook.current.saveAllFromAthletes(ATHLETES, "Test Meet" as never, SCHEDULE);
    });
    await flushEffects();

    expect(mockScheduleNotification).toHaveBeenCalledTimes(3);
    expect(hook.current.savedSessions).toHaveLength(3);
  });

  describe("a change that lands while the schedule is loading", () => {
    const SESSION_3 = "Test-Meet-3-Red";

    async function startHeldBatch() {
      await AsyncStorage.setItem(
        SESSION_KEY,
        JSON.stringify([
          makeSession(SESSION_3, {
            sessionNumber: 3,
            notes: "before",
            athleteNames: ["Hand Pick"],
          }),
        ]),
      );
      let release: () => void = () => {};
      mockServerSchedule.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(SCHEDULE);
          }),
      );
      const hook = await mountHook();
      let batch: Promise<{ total: number; saved: number }> = Promise.resolve({ total: 0, saved: 0 });
      await act(async () => {
        batch = hook.current.saveAllFromAthletes(ATHLETES, "Test Meet" as never);
      });
      await flushEffects();
      expect(mockServerSchedule).toHaveBeenCalledTimes(1);
      return {
        hook,
        finish: async () => {
          let result = { total: 0, saved: 0 };
          await act(async () => {
            release();
            result = await batch;
          });
          return result;
        },
      };
    }

    const stored = async () =>
      JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]") as Hook["savedSessions"];

    it("merges over an edit saved meanwhile instead of the old list", async () => {
      const { hook, finish } = await startHeldBatch();

      await act(async () => {
        await hook.current.saveSession(
          makeSession(SESSION_3, {
            sessionNumber: 3,
            notes: "after",
            athleteNames: ["Hand Pick", "Late Pick"],
          }),
        );
      });
      await expect(finish()).resolves.toEqual({ total: 3, saved: 3 });

      const row = (await stored()).find((s) => s.id === SESSION_3);
      expect(row?.notes).toBe("after");
      expect(row?.athleteNames).toEqual(["Hand Pick", "Late Pick", "Athlete 3"]);
      expect(hook.current.savedSessions.find((s) => s.id === SESSION_3)?.notes).toBe("after");
      const outbox = await readOutbox("user_1");
      expect(outbox.sessions[SESSION_3]).toMatchObject({
        op: "put",
        session: expect.objectContaining({ notes: "after" }),
      });
    });

    it("does not bring back the notes and names of a session unsaved meanwhile", async () => {
      const { hook, finish } = await startHeldBatch();

      await act(async () => {
        await hook.current.removeSession(SESSION_3);
      });
      await expect(finish()).resolves.toEqual({ total: 3, saved: 3 });

      const row = (await stored()).find((s) => s.id === SESSION_3);
      expect(row).toBeDefined();
      expect(row?.notes).toBeUndefined();
      expect(row?.athleteNames).toEqual(["Athlete 3"]);
      expect(hook.current.savedSessions.find((s) => s.id === SESSION_3)?.notes).toBeUndefined();
    });
  });
});

describe("saved-session cache validation", () => {
  const validSession = {
    id: "Test Meet-1-Red",
    meet: "Test Meet",
    sessionNumber: 1,
    platform: "Red",
    weightClass: "71kg",
    startTime: "10:00 AM",
    weighInTime: "8:00 AM",
    date: "2099-06-20",
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
  });

  it("drops only rows with no usable identity, keeping valid and legacy sessions", async () => {
    const legacy = { ...validSession, id: "legacy", athleteName: "Athlete One" };
    const current = { ...validSession, id: "current", athleteNames: ["Athlete Two"] };
    const unidentifiable = [
      { id: "partial", meet: "Test Meet" },
      { ...validSession, id: 123 },
      { ...validSession, id: "" },
      { ...validSession, meet: {} },
      { ...validSession, sessionNumber: 1.5 },
      { ...validSession, sessionNumber: -1 },
      { ...validSession, platform: null },
      null,
      "row",
    ];
    await AsyncStorage.setItem(
      "@saved_sessions_user_1",
      JSON.stringify([...unidentifiable, legacy, current]),
    );
    const hook = await mountHook();
    expect(hook.current.savedSessions).toEqual([legacy, current]);
  });

  it("normalises nullable fields instead of dropping the session", async () => {
    const written = {
      ...validSession,
      id: "nullable",
      sessionNumber: "2",
      weightClass: null,
      startTime: undefined,
      date: {},
      notes: null,
      athleteName: {},
      athleteNames: ["Athlete", 123],
    };
    await AsyncStorage.setItem("@saved_sessions_user_1", JSON.stringify([written]));
    const hook = await mountHook();
    expect(hook.current.savedSessions).toEqual([
      {
        id: "nullable",
        meet: "Test Meet",
        sessionNumber: 2,
        platform: "Red",
        weightClass: "",
        startTime: "",
        weighInTime: "8:00 AM",
        date: "",
        athleteNames: ["Athlete"],
      },
    ]);
  });

  it("ignores malformed cache", async () => {
    await AsyncStorage.setItem("@saved_sessions_user_1", "{");
    const hook = await mountHook();
    expect(hook.current.savedSessions).toEqual([]);
  });
});

describe("server reconcile with the pending-writes outbox", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockClerkUser = { id: "user_1" };
    mockGetToken.mockResolvedValue(TOKEN);
    mockPutSavedSession.mockReset();
    mockPutSavedSession.mockImplementation(async (_token, id) => ({
      session_id: id,
      updated_at: 1,
    }));
    mockFetchSavedSessions.mockReset();
    mockFetchSavedSessions.mockResolvedValue([]);
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: false });
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps a dirty local row through a non-empty server list while its PUT still fails", async () => {
    await AsyncStorage.setItem(
      SESSION_KEY,
      JSON.stringify([makeSession("Test-Meet-1-Red"), makeSession("Test-Meet-2-Red", { sessionNumber: 2 })]),
    );
    await AsyncStorage.setItem(
      "@saved_sessions_outbox_user_1",
      JSON.stringify({
        sessions: {
          "Test-Meet-2-Red": {
            op: "put",
            rev: 1,
            meet: "Test Meet",
            session: makeSession("Test-Meet-2-Red", { sessionNumber: 2 }),
          },
        },
        resets: {},
        nextRev: 2,
      }),
    );
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("down", 503, ""));
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id).sort()).toEqual([
      "Test-Meet-1-Red",
      "Test-Meet-2-Red",
    ]);
    expect(mockPutSavedSession).toHaveBeenCalledWith(
      TOKEN,
      "Test-Meet-2-Red",
      expect.objectContaining({ session_number: 2 }),
      WRITE_REVISION,
    );
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(1);
  });

  it("keeps a session saved while the reconcile's fetch was in flight", async () => {
    const hook = await mountHook();
    let resolveFetch: (rows: ReturnType<typeof apiRow>[]) => void = () => {};
    mockFetchSavedSessions.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );

    let loading: Promise<void> = Promise.resolve();
    await act(async () => {
      loading = hook.current.loadSavedSessions();
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-2-Red", { sessionNumber: 2 }));
    });
    await act(async () => {
      resolveFetch([apiRow("Test-Meet-1-Red")]);
      await loading;
    });

    expect(hook.current.savedSessions.map((s) => s.id).sort()).toEqual([
      "Test-Meet-1-Red",
      "Test-Meet-2-Red",
    ]);
  });

  it.each(["save", "remove"])("uploads sessions from before the outbox even when a new %s is sent first", async (action) => {
    const server = answerFromStoredRows();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("old"), makeSession("older")]));
    mockGetToken.mockResolvedValue(null);
    const offline = await mountHook();
    await act(async () => {
      if (action === "save") await offline.current.saveSession(makeSession("new"));
      else await offline.current.removeSession("older");
    });
    mockGetToken.mockResolvedValue(TOKEN);
    const hook = await mountHook();
    const expected = action === "save" ? ["new", "old", "older"] : ["old"];
    expect(hook.current.savedSessions.map((row) => row.id).sort()).toEqual(expected);
    expect([...server.keys()].sort()).toEqual(expected);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("holds a new save until it knows whether sessions from before the outbox reached the server", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("old")]));
    mockFetchSavedSessions.mockRejectedValue(new MeetCalApiError("down", 503, ""));
    const hook = await mountHook();
    await act(async () => { expect(await hook.current.saveSession(makeSession("new"))).toBe(true); });
    expect(mockPutSavedSession).not.toHaveBeenCalled();
    expect(hook.current.syncFailed).toBe(true);
    mockFetchSavedSessions.mockResolvedValue([apiRow("tablet")]);
    await act(async () => hook.current.loadSavedSessions());
    expect(mockPutSavedSession.mock.calls.map(([, id]) => id)).toEqual(["new"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("does not adopt a retried phone save as legacy data after a tablet removed it", async () => {
    const row = makeSession("a");
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([row]));
    await markSessionPut("user_1", row);
    mockPutSavedSession.mockRejectedValueOnce(new Error("reply lost"));
    await flushOutbox("user_1", async () => TOKEN);
    const hook = await mountHook();
    expect(mockPutSavedSession.mock.calls).toHaveLength(2);
    expect(mockPutSavedSession.mock.calls[1]).toEqual(mockPutSavedSession.mock.calls[0]);
    expect(hook.current.savedSessions).toEqual([]);
  });

  it("fetches the list again when the server refuses a write while it is read", async () => {
    const hook = await mountHook();
    let resolveFetch: (rows: ReturnType<typeof apiRow>[]) => void = () => {};
    mockFetchSavedSessions.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    const fetchesBefore = mockFetchSavedSessions.mock.calls.length;

    let loading: Promise<void> = Promise.resolve();
    await act(async () => {
      loading = hook.current.loadSavedSessions();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(mockFetchSavedSessions.mock.calls.length - fetchesBefore).toBe(1);
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("refused", 400, ""));
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });
    await act(async () => {
      resolveFetch([]);
      await loading;
    });

    expect(mockFetchSavedSessions.mock.calls.length - fetchesBefore).toBe(3);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
  });

  it("keeps the device's list when the server refuses a write during every fetch", async () => {
    const hook = await mountHook();
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });
    let fetches = 0;
    mockFetchSavedSessions.mockImplementation(async () => {
      fetches += 1;
      const session = makeSession(`Test-Meet-${fetches + 1}-Red`, { sessionNumber: fetches + 1 });
      mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("refused", 400, ""));
      await markSessionPut("user_1", session);
      await flushOutbox("user_1", async () => TOKEN);
      return [];
    });

    await act(async () => {
      await hook.current.loadSavedSessions();
    });

    expect(fetches).toBe(MAX_RECONCILE_FETCHES);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(hook.current.syncFailed).toBe(true);
  });

  it("leaves the outbox entry in place when the PUT fails and still reports the local save", async () => {
    mockPutSavedSession.mockRejectedValue(new Error("offline"));
    const hook = await mountHook();

    let saved = false;
    await act(async () => {
      saved = await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });

    expect(saved).toBe(true);
    expect((await readOutbox("user_1")).sessions["Test-Meet-1-Red"]).toMatchObject({ op: "put" });
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(1);
  });

  it("reports a save the server refuses instead of claiming success", async () => {
    const hook = await mountHook();
    mockPutSavedSession.mockRejectedValueOnce(
      new MeetCalApiError("too many saved sessions", 400, '{"error":"too many saved sessions","max":500}'),
    );

    let saved = true;
    await act(async () => {
      saved = await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });

    expect(saved).toBe(false);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(mockScheduleNotification).not.toHaveBeenCalled();
    expect(hook.current.savedSessions).toEqual([]);
    expect(hook.current.isSessionSaved("Test-Meet-1-Red")).toBe(false);
  });

  it("restores the previous version when the server refuses an edit", async () => {
    const hook = await mountHook();
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red", { notes: "kept" }));
    });
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("notes too long", 400, ""));
    mockFetchSavedSessions.mockRejectedValueOnce(new Error("offline"));

    let saved = true;
    await act(async () => {
      saved = await hook.current.saveSession(makeSession("Test-Meet-1-Red", { notes: "x".repeat(5000) }));
    });

    expect(saved).toBe(false);
    expect(hook.current.savedSessions.map((s) => s.notes)).toEqual(["kept"]);
  });

  it("fails a save the outbox cannot queue and leaves the saved version in place", async () => {
    const hook = await mountHook();
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red", { notes: "kept" }));
    });
    mockPutSavedSession.mockClear();

    let saved = true;
    await act(async () => {
      saved = await hook.current.saveSession(makeSession("Test-Meet-1-Red", { sessionNumber: 0, notes: "lost" }));
    });

    expect(saved).toBe(false);
    expect(mockPutSavedSession).not.toHaveBeenCalled();
    expect(hook.current.savedSessions.map((s) => s.notes)).toEqual(["kept"]);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("drops a clean local row the server no longer has, even when the list is empty", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);

    mockFetchSavedSessions.mockResolvedValue([]);
    await act(async () => {
      await hook.current.loadSavedSessions();
    });

    expect(hook.current.savedSessions).toEqual([]);
    expect(mockPutSavedSession).not.toHaveBeenCalled();
  });

  it("uploads rows from a pre-outbox build once when the server has none", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    answerFromStoredRows();

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(mockPutSavedSession).toHaveBeenCalledWith(TOKEN, "Test-Meet-1-Red", expect.anything(), WRITE_REVISION);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  describe("a session from before the outbox that the server refuses", () => {
    async function mountWithRefusedSession() {
      const server = answerFromStoredRows();
      const accept = mockPutSavedSession.getMockImplementation()!;
      mockPutSavedSession.mockImplementation(async (token, id, body, revision) => {
        try {
          requireSavedSessionWhen(body.session_number, body.date, body.start_time);
        } catch {
          throw new MeetCalApiError("date must be a valid YYYY-MM-DD date", 400, "");
        }
        return accept(token, id, body, revision);
      });
      await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("fine"), makeSession("old", { date: "6/20/2099" })]));
      return { server, hook: await mountHook() };
    }
    const ids = (hook: { current: Hook }) => hook.current.savedSessions.map(({ id }) => id).sort();
    const sends = () => mockPutSavedSession.mock.calls.filter(([, id]) => id === "old").length;

    it("stays on this device, is sent once and leaves nothing pending", async () => {
      const { server, hook } = await mountWithRefusedSession();
      await act(async () => hook.current.loadSavedSessions());
      expect(ids(hook)).toEqual(["fine", "old"]);
      expect([...server.keys()]).toEqual(["fine"]);
      expect(hook.current.syncFailed).toBe(false);
      const restarted = await mountHook();
      expect(ids(restarted)).toEqual(["fine", "old"]);
      expect(sends()).toBe(1);
    });

    it("can be removed for good", async () => {
      const { hook } = await mountWithRefusedSession();
      await act(async () => { expect(await hook.current.removeSession("old")).toBe(true); });
      await act(async () => hook.current.loadSavedSessions());
      expect(ids(await mountHook())).toEqual(["fine"]);
    });

    it("survives an edit the server refuses too, and is sent again once its date is right", async () => {
      const { server, hook } = await mountWithRefusedSession();
      await act(async () => { expect(await hook.current.saveSession(makeSession("old", { date: "6/21/2099" }))).toBe(false); });
      await flushEffects();
      expect(hook.current.savedSessions.find(({ id }) => id === "old")?.date).toBe("6/20/2099");
      await act(async () => { expect(await hook.current.saveSession(makeSession("old"))).toBe(true); });
      expect([...server.keys()].sort()).toEqual(["fine", "old"]);
    });

    it("follows the server once another device has saved the same session", async () => {
      const { server, hook } = await mountWithRefusedSession();
      server.set("old", apiRow("old"));
      await act(async () => hook.current.loadSavedSessions());
      expect(hook.current.savedSessions.find(({ id }) => id === "old")?.date).toBe("2099-06-20");
      server.delete("old");
      await act(async () => hook.current.loadSavedSessions());
      expect(ids(hook)).toEqual(["fine"]);
    });
  });

  it("shares one in-flight load between concurrent callers", async () => {
    const hook = await mountHook();
    mockFetchSavedSessions.mockClear();

    await act(async () => {
      await Promise.all([hook.current.loadSavedSessions(), hook.current.loadSavedSessions()]);
    });

    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(1);
  });

  it("does not repaint the previous user's sessions after sign-out mid-load", async () => {
    let resolveFetch: (rows: ReturnType<typeof apiRow>[]) => void = () => {};
    mockFetchSavedSessions.mockImplementation(
      () => new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const hook = await mountHook();

    mockClerkUser = null;
    const { getCachedAuthState } = jest.requireMock("@/lib/authCache");
    getCachedAuthState.mockResolvedValueOnce({ isSignedIn: false, userId: null });
    await hook.rerender();
    await act(async () => {
      resolveFetch([apiRow("Test-Meet-1-Red")]);
    });
    await flushEffects();

    expect(hook.current.savedSessions).toEqual([]);
    expect(hook.current.isLoading).toBe(false);
  });

  it("shows the list again after signing out and back in while an earlier load is slow", async () => {
    const { getCachedAuthState } = jest.requireMock("@/lib/authCache");
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    const hook = await mountHook();
    const switchTo = async (user: typeof mockClerkUser) => {
      mockClerkUser = user;
      if (!user) getCachedAuthState.mockResolvedValueOnce({ isSignedIn: false, userId: null });
      await hook.rerender();
    };
    let finishSlowRead = () => {};
    mockFetchSavedSessions.mockImplementationOnce(() => new Promise((resolve) => {
      finishSlowRead = () => resolve([apiRow("Test-Meet-1-Red")]);
    }));
    await act(async () => { void hook.current.loadSavedSessions(); });
    await switchTo(null);
    await switchTo({ id: "user_1" });
    await switchTo(null);
    await act(async () => { void hook.current.loadSavedSessions(); });
    await switchTo({ id: "user_1" });
    await act(async () => finishSlowRead());
    await flushEffects();

    expect(hook.current.savedSessions.map(({ id }) => id)).toEqual(["Test-Meet-1-Red"]);
    expect(hook.current.isLoading).toBe(false);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("still says the list is not synced after a later save clears an expired sign-in", async () => {
    mockFetchSavedSessions.mockRejectedValueOnce(new MeetCalApiError("expired", 401, ""));
    const hook = await mountHook();
    expect(hook.current.authExpired).toBe(true);

    await act(async () => { await hook.current.saveSession(makeSession("y")); });
    expect(hook.current.authExpired).toBe(false);
    expect(hook.current.syncFailed).toBe(true);

    await act(async () => { await hook.current.loadSavedSessions(); });
    expect(hook.current.syncFailed).toBe(false);
  });

  it("replays the outbox when the network comes back", async () => {
    mockPutSavedSession.mockRejectedValueOnce(new Error("offline"));
    const hook = await mountHook();
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(1);
    mockPutSavedSession.mockClear();

    await act(async () => {
      setConnected(true);
    });
    await flushEffects();
    expect(mockPutSavedSession).not.toHaveBeenCalled();

    await act(async () => {
      dropAndRestoreConnection();
    });
    await flushEffects();

    expect(mockPutSavedSession).toHaveBeenCalledWith(TOKEN, "Test-Meet-1-Red", expect.anything(), WRITE_REVISION);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("caps athlete_names at the backend limit locally and on the wire", async () => {
    const hook = await mountHook();
    const names = Array.from({ length: MAX_SAVED_SESSION_ATHLETE_NAMES + 5 }, (_, i) => `A${i}`);

    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red", { athleteNames: names }));
    });

    const body = itemAt(mockPutSavedSession.mock.calls, 0)[2];
    expect(body.athlete_names).toHaveLength(MAX_SAVED_SESSION_ATHLETE_NAMES);
    expect(itemAt(hook.current.savedSessions, 0).athleteNames).toHaveLength(MAX_SAVED_SESSION_ATHLETE_NAMES);
  });

  it("flags an expired session on 401 instead of only logging", async () => {
    mockFetchSavedSessions.mockRejectedValue(new MeetCalApiError("expired", 401, ""));
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));

    const hook = await mountHook();

    expect(hook.current.authExpired).toBe(true);
    expect(hook.current.savedSessions).toHaveLength(1);
  });

  it("clears the expired flag once the server answers again", async () => {
    mockFetchSavedSessions.mockRejectedValueOnce(new MeetCalApiError("expired", 401, ""));
    const hook = await mountHook();
    expect(hook.current.authExpired).toBe(true);

    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    await act(async () => {
      await hook.current.loadSavedSessions();
    });

    expect(hook.current.authExpired).toBe(false);
  });

  it("reconciles with the server when Clerk resolves the id the cache already gave", async () => {
    mockClerkUser = null;
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    await AsyncStorage.setItem("@saved_sessions_outbox_seeded_user_1", "1");
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);
    expect(mockFetchSavedSessions).not.toHaveBeenCalled();

    mockClerkUser = { id: "user_1" };
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red"), apiRow("Test-Meet-2-Red")]);
    await hook.rerender();

    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(1);
    expect(hook.current.savedSessions).toHaveLength(2);

    await hook.rerender();
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(1);
  });

  it("cancels the reminder of a session the auto-unsave prune removes", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-1-Red", data: { identifier: "Test-Meet-1-Red" } },
    ]);
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red", STARTED)]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });

    const hook = await mountHook();

    expect(hook.current.savedSessions).toEqual([]);
    expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
  });

  it("prunes only once RevenueCat confirms the subscription, not on the cached hint", async () => {
    answerFromStoredRows();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red", STARTED)]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConfirmedIsSubscribed = null;

    const hook = await mountHook();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(mockDeleteSavedSession).not.toHaveBeenCalled();

    mockConfirmedIsSubscribed = true;
    await hook.rerender();

    expect(hook.current.savedSessions).toEqual([]);
  });

  it("never prunes on the previous account's confirmed subscription after a switch", async () => {
    answerFromStoredRows();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red", STARTED)]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConfirmedFor = "user_0";

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(mockDeleteSavedSession).not.toHaveBeenCalled();
  });

  it("keeps a session the downloaded schedule moved to a later day", async () => {
    answerFromStoredRows();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red", STARTED)]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockStoredSchedule.mockResolvedValue(SCHEDULE);
    try {
      const hook = await mountHook();
      expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
      expect(mockDeleteSavedSession).not.toHaveBeenCalled();
    } finally {
      mockStoredSchedule.mockResolvedValue([]);
    }
  });

  it("loads again after a load in flight when RevenueCat confirms mid-load", async () => {
    mockConfirmedIsSubscribed = null;
    let release!: () => void;
    mockFetchSavedSessions.mockImplementationOnce(
      () => new Promise((resolve) => {
        release = () => resolve([]);
      }),
    );
    const hook = await mountHook();
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(1);

    mockConfirmedIsSubscribed = true;
    await hook.rerender();
    await act(async () => release());
    await flushEffects();

    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(2);
  });

  it("never prunes for a lapse RevenueCat reports, though the cache says subscribed", async () => {
    answerFromStoredRows();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red", STARTED)]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConfirmedIsSubscribed = false;

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(mockDeleteSavedSession).not.toHaveBeenCalled();
  });

  it("keeps local sessions and does not shrink storage when getToken() rejects", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    const setItem = AsyncStorage.setItem as jest.MockedFunction<typeof AsyncStorage.setItem>;
    const removeItem = AsyncStorage.removeItem as jest.MockedFunction<
      typeof AsyncStorage.removeItem
    >;
    setItem.mockClear();
    removeItem.mockClear();
    mockFetchSavedSessions.mockResolvedValue([]);
    mockGetToken.mockRejectedValue(new Error("Clerk: token refresh failed"));

    const hook = await mountHook();

    expect(mockFetchSavedSessions).not.toHaveBeenCalled();
    expect(mockFetchUserPreferences).not.toHaveBeenCalled();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(hook.current.isLoading).toBe(false);
    expect(setItem.mock.calls.some(([key]) => key === SESSION_KEY)).toBe(false);
    expect(removeItem.mock.calls.some(([key]) => key === SESSION_KEY)).toBe(false);
    expect(JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]")).toHaveLength(1);
  });

  it("does not reconcile with a token issued for a different user", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockFetchSavedSessions.mockResolvedValue([apiRow("Someone-Elses-1-Red")]);
    mockGetToken.mockResolvedValue(jwtFor("user_2"));

    const hook = await mountHook();

    expect(mockFetchSavedSessions).not.toHaveBeenCalled();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]")).toHaveLength(1);
  });

  it("serialises concurrent saves so neither row is lost", async () => {
    const hook = await mountHook();

    await act(async () => {
      await Promise.all([
        hook.current.saveSession(makeSession("Test-Meet-1-Red")),
        hook.current.saveSession(makeSession("Test-Meet-2-Red", { sessionNumber: 2 })),
        hook.current.saveSession(makeSession("Test-Meet-3-Red", { sessionNumber: 3 })),
      ]);
    });

    expect(hook.current.savedSessions.map((s) => s.id).sort()).toEqual([
      "Test-Meet-1-Red",
      "Test-Meet-2-Red",
      "Test-Meet-3-Red",
    ]);
    const stored = JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]");
    expect(stored).toHaveLength(3);
  });

  it("returns the same object and actions across renders with no state change", async () => {
    const hook = await mountHook();
    const first = hook.current;

    await hook.rerender();

    expect(hook.current).toBe(first);
    expect(hook.current.saveSession).toBe(first.saveSession);
    expect(hook.current.removeSession).toBe(first.removeSession);
  });
});

describe("destructive writes: resets, removals and batch saves", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockClerkUser = { id: "user_1" };
    mockGetToken.mockResolvedValue(TOKEN);
    mockPutSavedSession.mockReset();
    mockPutSavedSession.mockImplementation(async (_token, id) => ({
      session_id: id,
      updated_at: 1,
    }));
    mockDeleteSavedSession.mockReset();
    mockDeleteSavedSession.mockResolvedValue({ deleted: true });
    mockDeleteSavedSessions.mockReset();
    mockDeleteSavedSessions.mockResolvedValue({ deleted_count: 1 });
    mockFetchSavedSessions.mockReset();
    mockFetchSavedSessions.mockResolvedValue([]);
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: false });
    mockServerSchedule.mockReset();
    mockStoredSchedule.mockReset();
    mockStoredSchedule.mockResolvedValue([]);
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const OTHER_MEET = "Other Meet";

  async function mountWithTwoMeets() {
    mockFetchSavedSessions.mockResolvedValue([
      apiRow("Test-Meet-1-Red"),
      { ...apiRow("Other-Meet-1-Red"), meet: OTHER_MEET },
    ]);
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(2);
    return hook;
  }

  describe.each(["save", "remove", "reset", "reset all"])("interrupted %s", (action) => {
    const id = "Test-Meet-1-Red";
    const other = "Other-Meet-1-Red";
    const apply = (hook: Hook) => action === "save" ? hook.saveSession(makeSession(id, { notes: "new" }))
      : action === "remove" ? hook.removeSession(id)
      : hook.resetAllSessions(action === "reset" ? "Test Meet" : undefined);

    it.each(["queue", "list", "watch", "ready", "ack"].flatMap((boundary) =>
      ["lost", "rejected"].map((fault) => ({ boundary, fault }))))("recovers after a $fault $boundary write", async ({ boundary, fault }) => {
      const hook = await mountWithTwoMeets();
      const write = jest.mocked(AsyncStorage.setItem);
      const original = write.getMockImplementation()!;
      let queueWrites = 0;
      let interrupted = false;
      const started = Date.now();
      write.mockImplementation(async (key, value) => {
        const step = key === SESSION_KEY ? "list" : key === getSessionEditTimesKey("user_1") ? "watch"
          : key === getSavedSessionsOutboxKey("user_1") ? ["queue", "ready", "ack"][queueWrites++] : null;
        if (step === boundary) {
          interrupted = true;
          if (fault === "lost") return;
          throw new Error("disk full");
        }
        return original(key, value);
      });
      try {
        await act(async () => { expect(await apply(hook.current)).toBe(boundary !== "queue"); });
      } finally {
        write.mockImplementation(original);
      }
      expect(interrupted).toBe(true);
      const expected = boundary === "queue" || action === "save" ? [id, other] : action === "reset all" ? [] : [other];
      const check = (state: Hook) => {
        expect(state.savedSessions.map((row) => row.id)).toEqual(expected);
        if (action === "save") expect(state.savedSessions[0]?.notes).toBe(boundary === "queue" ? undefined : "new");
      };
      check(hook.current);
      expect(hook.current.syncFailed).toBe(boundary !== "queue");
      const sent = () => [...mockPutSavedSession.mock.calls, ...mockDeleteSavedSession.mock.calls, ...mockDeleteSavedSessions.mock.calls];
      expect(sent()).toHaveLength(boundary === "ack" ? 1 : 0);
      mockGetToken.mockResolvedValue(null);
      const restarted = await mountHook();
      check(restarted.current);
      expect(hasEditSince(await readSessionEditTimes("user_1"), id, "Test Meet", started)).toBe(boundary !== "queue");
      mockGetToken.mockResolvedValue(TOKEN);
      const tablet = { ...apiRow(id), notes: "tablet" };
      mockFetchSavedSessions.mockResolvedValue([tablet]);
      await act(async () => restarted.current.loadSavedSessions());
      expect(sent()).toHaveLength(boundary === "queue" ? 0 : boundary === "ack" ? 2 : 1);
      if (boundary === "ack") expect(sent()[1]).toEqual(sent()[0]);
      expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
      expect(restarted.current.savedSessions.map((row) => row.notes)).toEqual(["tablet"]);
    });

    it("restores the previous state after a definitive refusal", async () => {
      const hook = await mountWithTwoMeets();
      const before = hook.current.savedSessions;
      const refusal = new MeetCalApiError("invalid", 400, "");
      mockPutSavedSession.mockRejectedValueOnce(refusal);
      mockDeleteSavedSession.mockRejectedValueOnce(refusal);
      mockDeleteSavedSessions.mockRejectedValueOnce(refusal);
      await act(async () => { expect(await apply(hook.current)).toBe(false); });
      expect(hook.current.savedSessions).toEqual(expect.arrayContaining(before));
      expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    });
  });

  it.each(["remove", "reset", "reset all", "reset then remove"])("discards an older build's uncommitted %s before replay", async (action) => {
    const id = "Test-Meet-1-Red";
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession(id)]));
    await AsyncStorage.setItem(getSavedSessionsOutboxKey("user_1"), JSON.stringify({
      sessions: action.endsWith("remove") ? { [id]: { op: "delete", rev: 5, meet: "Test Meet" } } : {},
      resets: action === "remove" ? {} : { [action === "reset" ? "Test Meet" : "*"]: 4 },
      nextRev: 6,
    }));
    mockFetchSavedSessions.mockResolvedValue([apiRow(id)]);
    const hook = await mountHook();
    expect(hook.current.isSessionSaved(id)).toBe(true);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(mockDeleteSavedSession).not.toHaveBeenCalled();
    expect(mockDeleteSavedSessions).not.toHaveBeenCalled();
  });

  it("never reports a reset as failed when the first write and its readbacks lose their replies", async () => {
    const hook = await mountWithTwoMeets();
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    write.mockImplementationOnce(async (key, value) => {
      await original(key, value);
      const error = new Error("storage unavailable");
      jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockRejectedValueOnce(error);
      throw error;
    });
    await act(async () => { expect(await hook.current.resetAllSessions()).toBe(true); });
    expect(hook.current.syncFailed).toBe(true);
    expect(hook.current.savedSessions).toEqual([]);
    expect(mockDeleteSavedSessions).not.toHaveBeenCalled();
    mockFetchSavedSessions.mockResolvedValue([]);
    await act(async () => hook.current.loadSavedSessions());
    expect(mockDeleteSavedSessions).toHaveBeenCalledTimes(1);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("does not report a committed reset as failed after stale verification reads", async () => {
    const hook = await mountWithTwoMeets();
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    write.mockImplementationOnce(async (key, value) => {
      const before = await AsyncStorage.getItem(key);
      await original(key, value);
      jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(before).mockResolvedValueOnce(before);
    });
    await act(async () => { expect(await hook.current.resetAllSessions()).toBe(true); });
    expect(hook.current.savedSessions).toEqual([]);
    expect(mockDeleteSavedSessions).toHaveBeenCalledTimes(1);
  });

  it("cannot replay a refused reset after a silently lost acknowledgement clear", async () => {
    const hook = await mountWithTwoMeets();
    mockDeleteSavedSessions.mockImplementationOnce(async () => {
      jest.mocked(AsyncStorage.setItem).mockResolvedValueOnce(undefined);
      throw new MeetCalApiError("invalid", 400, "");
    });
    await act(async () => { expect(await hook.current.resetAllSessions()).toBe(false); });
    await act(async () => hook.current.loadSavedSessions());
    expect(mockDeleteSavedSessions).toHaveBeenCalledTimes(1);
    expect(hook.current.savedSessions).toHaveLength(2);
  });

  it("restores a refused delete without discarding a concurrent save elsewhere", async () => {
    const hook = await mountWithTwoMeets();
    let refuse = () => {};
    mockDeleteSavedSession.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      refuse = () => reject(new MeetCalApiError("invalid", 400, ""));
    }));
    let removal = Promise.resolve(true);
    let saving = Promise.resolve(false);
    await act(async () => { removal = hook.current.removeSession("Test-Meet-1-Red"); });
    await act(async () => { saving = hook.current.saveSession(makeSession("new")); });
    mockFetchSavedSessions.mockResolvedValue([
      apiRow("Test-Meet-1-Red"),
      { ...apiRow("Other-Meet-1-Red"), meet: OTHER_MEET },
      apiRow("new"),
    ]);
    await act(async () => {
      refuse();
      expect(await removal).toBe(false);
      expect(await saving).toBe(true);
    });
    expect(hook.current.savedSessions.map((row) => row.id).sort()).toEqual(["Other-Meet-1-Red", "Test-Meet-1-Red", "new"]);
  });

  it("says a write is pending only until a later action delivers it", async () => {
    const hook = await mountHook();
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("down", 503, ""));
    await act(async () => { await hook.current.saveSession(makeSession("a")); });
    expect(hook.current.syncFailed).toBe(true);
    await act(async () => { await hook.current.saveSession(makeSession("b")); });
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("does not say a first attempt failed while it is still being sent", async () => {
    const hook = await mountHook();
    let answer = () => {};
    mockPutSavedSession.mockImplementationOnce((_token, id) => new Promise((resolve) => {
      answer = () => resolve({ session_id: id, updated_at: 1 });
    }));
    let saving = Promise.resolve(false);
    let loading = Promise.resolve();
    await act(async () => { saving = hook.current.saveSession(makeSession("a")); });
    await act(async () => { loading = hook.current.loadSavedSessions(); });
    expect(mockPutSavedSession).toHaveBeenCalledTimes(1);
    expect(hook.current.syncFailed).toBe(false);
    await act(async () => { answer(); await Promise.all([saving, loading]); });
    expect(hook.current.syncFailed).toBe(false);
  });

  it("stops saying a change is pending once a later save repairs the list and sends both", async () => {
    const hook = await mountHook();
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    write.mockImplementation(async (key, value) => {
      if (key === SESSION_KEY) throw new Error("disk full");
      return original(key, value);
    });
    await act(async () => { await hook.current.saveSession(makeSession("a")); });
    write.mockImplementation(original);
    expect(hook.current.syncFailed).toBe(true);
    await act(async () => { await hook.current.saveSession(makeSession("b")); });
    expect(mockPutSavedSession.mock.calls.map(([, id]) => id)).toEqual(["a", "b"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it.each(["save", "remove"])("reports a refused %s whose first flush stopped for another edit", async (action) => {
    const hook = await mountWithTwoMeets();
    const id = action === "save" ? "new" : "Test-Meet-1-Red";
    let answerFirst = () => {};
    let releaseList = () => {};
    mockPutSavedSession.mockImplementation(async (_token, key) => {
      if (key === "first") await new Promise<void>((resolve) => { answerFirst = resolve; });
      if (key === "new") throw new MeetCalApiError("invalid", 400, "");
      return { session_id: key, updated_at: 1 };
    });
    mockDeleteSavedSession.mockRejectedValue(new MeetCalApiError("invalid", 400, ""));
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    const results: Promise<boolean>[] = [];
    await act(async () => { results.push(hook.current.saveSession(makeSession("first"))); });
    await act(async () => {
      results.push(action === "save" ? hook.current.saveSession(makeSession(id)) : hook.current.removeSession(id));
    });
    write.mockImplementation(async (key, value) => {
      if (key === SESSION_KEY && value.includes('"last"')) await new Promise<void>((resolve) => { releaseList = resolve; });
      return original(key, value);
    });
    await act(async () => { results.push(hook.current.saveSession(makeSession("last"))); });
    await act(async () => { answerFirst(); });
    write.mockImplementation(original);
    await act(async () => { releaseList(); expect(await Promise.all(results)).toEqual([true, false, true]); });
    expect(hook.current.isSessionSaved(id)).toBe(action === "remove");
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it.each(["save", "remove"])("sends the queued %s again when the save that replaced it is refused", async (action) => {
    const hook = await mountWithTwoMeets();
    const id = "Test-Meet-1-Red";
    mockGetToken.mockResolvedValue(null);
    await act(async () => {
      if (action === "save") await hook.current.saveSession(makeSession(id, { notes: "v1" }));
      else await hook.current.removeSession(id);
    });
    mockGetToken.mockResolvedValue(TOKEN);
    mockFetchSavedSessions.mockRejectedValueOnce(new Error("offline"));
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    await act(async () => { expect(await hook.current.saveSession(makeSession(id, { notes: "v2" }))).toBe(false); });
    expect(mockPutSavedSession.mock.calls.map(([, , body]) => body.notes)).toEqual(action === "save" ? ["v2", "v1"] : ["v2"]);
    expect(mockDeleteSavedSession).toHaveBeenCalledTimes(action === "save" ? 0 : 1);
    expect(hook.current.savedSessions.filter((row) => row.id === id).map((row) => row.notes)).toEqual(action === "save" ? ["v1"] : []);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("takes the server's list when the write restored by a refusal is refused too", async () => {
    const hook = await mountWithTwoMeets();
    mockGetToken.mockResolvedValue(null);
    await act(async () => { await hook.current.saveSession(makeSession("a", { notes: "v1" })); });
    mockGetToken.mockResolvedValue(TOKEN);
    mockPutSavedSession.mockRejectedValue(new MeetCalApiError("too many", 400, ""));
    await act(async () => { expect(await hook.current.saveSession(makeSession("a", { notes: "v2" }))).toBe(false); });
    await flushEffects();
    expect(mockPutSavedSession).toHaveBeenCalledTimes(2);
    expect(hook.current.savedSessions.map((row) => row.id).sort()).toEqual(["Other-Meet-1-Red", "Test-Meet-1-Red"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  describe("cold start with a write still queued", () => {
    beforeEach(async () => {
      mockGetToken.mockResolvedValue(null);
      const earlier = await mountHook();
      await act(async () => { await earlier.current.saveSession(makeSession("a")); });
      expect(earlier.current.syncFailed).toBe(true);
    });

    it("does not say syncing failed until the first attempt has", async () => {
      mockGetToken.mockResolvedValue(TOKEN);
      let fail = () => {};
      mockPutSavedSession.mockImplementationOnce(() => new Promise((_resolve, reject) => {
        fail = () => reject(new MeetCalApiError("down", 503, ""));
      }));
      const hook = await mountHook();
      expect(mockPutSavedSession).toHaveBeenCalledTimes(1);
      expect(hook.current.syncFailed).toBe(false);
      await act(async () => { fail(); });
      expect(hook.current.syncFailed).toBe(true);
    });

    it("says so when there is no token to send it with", async () => {
      const hook = await mountHook();
      expect(hook.current.syncFailed).toBe(true);
    });

    it.each(["reopening", "saving again"])("gives sign-in a moment before saying so after %s", async (step) => {
      mockClerkUser = null;
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "Date", "performance"] });
      try {
        const hook = await mountHook();
        if (step === "saving again") await act(async () => { await hook.current.saveSession(makeSession("b")); });
        expect(hook.current.isSessionSaved("a")).toBe(true);
        expect(hook.current.syncFailed).toBe(false);
        await act(async () => { await jest.advanceTimersByTimeAsync(SIGN_IN_GRACE_MS); });
        expect(hook.current.syncFailed).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it("says so at once when a save is made long after sign-in did not come back", async () => {
    await mountWithTwoMeets();
    mockClerkUser = null;
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "Date", "performance"] });
    try {
      const hook = await mountHook();
      await act(async () => { await jest.advanceTimersByTimeAsync(SIGN_IN_GRACE_MS); });
      expect(hook.current.savedSessions).toHaveLength(2);
      expect(hook.current.syncFailed).toBe(false);
      await act(async () => { await hook.current.saveSession(makeSession("b")); });
      expect(hook.current.syncFailed).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it("takes a refused save off the list when undoing it could not be stored", async () => {
    const hook = await mountWithTwoMeets();
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    let failures = 0;
    mockPutSavedSession.mockImplementationOnce(async () => {
      write.mockImplementation(async (key, value) => {
        if (key === SESSION_KEY && (failures += 1) === 1) throw new Error("disk full");
        return original(key, value);
      });
      throw new MeetCalApiError("too many", 400, "");
    });
    try {
      await act(async () => { expect(await hook.current.saveSession(makeSession("n"))).toBe(false); });
      await flushEffects();
    } finally {
      write.mockImplementation(original);
    }
    expect(failures).toBeGreaterThan(0);
    expect(hook.current.isSessionSaved("n")).toBe(false);
    expect(await AsyncStorage.getItem(SESSION_KEY)).not.toContain('"n"');
  });

  it.each(["save", "remove"])("shows the server's list after two overlapping %ss of one session are refused", async (action) => {
    const hook = await mountWithTwoMeets();
    const id = action === "save" ? "n" : "Test-Meet-1-Red";
    const edit = (notes: string) => action === "save" ? hook.current.saveSession(makeSession(id, { notes })) : hook.current.removeSession(id);
    const refusal = new MeetCalApiError("invalid", 400, "");
    let second = Promise.resolve(true);
    const refuse = async () => {
      if (mockPutSavedSession.mock.calls.length + mockDeleteSavedSession.mock.calls.length === 1) second = edit("v2");
      throw refusal;
    };
    mockPutSavedSession.mockImplementation(refuse);
    mockDeleteSavedSession.mockImplementation(refuse);
    await act(async () => { expect(await edit("v1")).toBe(false); await second; });
    await flushEffects();
    expect(hook.current.savedSessions.map((row) => row.id).sort()).toEqual(["Other-Meet-1-Red", "Test-Meet-1-Red"]);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("shows the server's list after a save that a newer change on another device superseded", async () => {
    const hook = await mountWithTwoMeets();
    mockPutSavedSession.mockResolvedValue({ session_id: "a", updated_at: 1, superseded: true });
    await act(async () => { expect(await hook.current.saveSession(makeSession("a"))).toBe(true); });
    await flushEffects();
    expect(hook.current.savedSessions.map((row) => row.id).sort()).toEqual(["Other-Meet-1-Red", "Test-Meet-1-Red"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("does not reload the list once per action when overlapping saves are refused", async () => {
    const hook = await mountHook();
    const fetches = mockFetchSavedSessions.mock.calls.length;
    let answer = () => {};
    mockPutSavedSession.mockRejectedValue(new MeetCalApiError("too many", 400, ""));
    mockPutSavedSession.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      answer = () => reject(new MeetCalApiError("too many", 400, ""));
    }));
    const ids = ["a", "b", "c", "d", "e", "f"];
    const saves: Promise<boolean>[] = [];
    for (const id of ids) await act(async () => { saves.push(hook.current.saveSession(makeSession(id))); });
    await act(async () => { answer(); expect(await Promise.all(saves)).toEqual(ids.map(() => false)); });
    await flushEffects();
    expect(mockFetchSavedSessions.mock.calls.length - fetches).toBeLessThanOrEqual(2);
    expect(hook.current.savedSessions).toEqual([]);
    expect(hook.current.isLoading).toBe(false);
  });

  it("keeps a delete that a refused save restored when a load overlaps its retry", async () => {
    const hook = await mountWithTwoMeets();
    const id = "Test-Meet-1-Red";
    mockGetToken.mockResolvedValue(null);
    await act(async () => { await hook.current.removeSession(id); });
    mockGetToken.mockResolvedValue(TOKEN);
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    let drop = () => {};
    mockDeleteSavedSession.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      drop = () => reject(new Error("offline"));
    }));
    mockDeleteSavedSession.mockImplementation(async () => {
      mockFetchSavedSessions.mockResolvedValue([{ ...apiRow("Other-Meet-1-Red"), meet: OTHER_MEET }]);
      return { deleted: true };
    });
    let saving = Promise.resolve(true);
    let loading = Promise.resolve();
    await act(async () => { saving = hook.current.saveSession(makeSession(id)); });
    await act(async () => { loading = hook.current.loadSavedSessions(); });
    await act(async () => { drop(); await Promise.all([saving, loading]); });
    await flushEffects();
    expect(mockDeleteSavedSession).toHaveBeenCalledTimes(2);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(hook.current.isSessionSaved(id)).toBe(false);
  });

  it("keeps a session off the list while a delete restored by a refused save waits", async () => {
    const hook = await mountWithTwoMeets();
    const id = "Test-Meet-1-Red";
    mockGetToken.mockResolvedValue(null);
    await act(async () => { await hook.current.removeSession(id); });
    mockGetToken.mockResolvedValue(TOKEN);
    mockDeleteSavedSession.mockRejectedValue(new Error("offline"));
    mockFetchSavedSessions.mockRejectedValue(new Error("offline"));
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    let refused = false;
    mockPutSavedSession.mockImplementationOnce(async () => {
      refused = true;
      throw new MeetCalApiError("invalid", 400, "");
    });
    write.mockImplementation(async (key, value) => {
      if (refused && key === SESSION_KEY) throw new Error("disk full");
      return original(key, value);
    });
    await act(async () => { await hook.current.saveSession(makeSession(id)); });
    write.mockImplementation(original);
    expect(await AsyncStorage.getItem(SESSION_KEY)).toContain(id);
    mockGetToken.mockResolvedValue(null);
    const restarted = await mountHook();
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(1);
    expect(restarted.current.isSessionSaved(id)).toBe(false);
    await act(async () => { await restarted.current.saveSession(makeSession("b")); });
    expect(restarted.current.savedSessions.map((row) => row.id).sort()).toEqual(["Other-Meet-1-Red", "b"]);
  });

  describe("a removal that storage could not confirm while an earlier save is sent", () => {
    const id = "Test-Meet-1-Red";
    const unavailable = new Error("storage unavailable");

    async function finishSaveAfterUnconfirmedRemoval(finish: (resolve: () => void, reject: (error: Error) => void) => void) {
      const hook = await mountWithTwoMeets();
      let settle = () => {};
      mockPutSavedSession.mockImplementationOnce((_token, key) => new Promise((resolve, reject) => {
        settle = () => finish(() => resolve({ session_id: key, updated_at: 1 }), reject);
      }));
      let saving = Promise.resolve(false);
      await act(async () => { saving = hook.current.saveSession(makeSession("x")); });
      jest.mocked(AsyncStorage.setItem).mockImplementationOnce(async () => {
        const read = jest.mocked(AsyncStorage.getItem);
        for (let i = 0; i < 3; i += 1) read.mockRejectedValueOnce(unavailable);
        throw unavailable;
      });
      await act(async () => { expect(await hook.current.removeSession(id)).toBe(true); });
      expect(hook.current.isSessionSaved(id)).toBe(false);
      await act(async () => { settle(); await saving; });
      return hook;
    }

    it("stays marked as pending when the save is accepted, and is made by the next load", async () => {
      const hook = await finishSaveAfterUnconfirmedRemoval((resolve) => resolve());
      expect(hook.current.isSessionSaved(id)).toBe(false);
      expect(hook.current.syncFailed).toBe(true);
      expect(mockDeleteSavedSession).not.toHaveBeenCalled();
      mockDeleteSavedSession.mockImplementation(async () => {
        mockFetchSavedSessions.mockResolvedValue([apiRow("x")]);
        return { deleted: true };
      });
      await act(async () => hook.current.loadSavedSessions());
      expect(mockDeleteSavedSession.mock.calls.map(([, removed]) => removed)).toEqual([id]);
      expect(hook.current.isSessionSaved(id)).toBe(false);
      expect(hook.current.syncFailed).toBe(false);
    });

    it("stays marked as pending when the queue cannot be read afterwards", async () => {
      const read = jest.mocked(AsyncStorage.getItem);
      const original = read.getMockImplementation()!;
      let hook: { current: Hook };
      try {
        hook = await finishSaveAfterUnconfirmedRemoval((resolve) => {
          resolve();
          let reads = 0;
          read.mockImplementation(async (key) => {
            const value = await original(key);
            const drained = key === getSavedSessionsOutboxKey("user_1") && value !== null && JSON.parse(value).sessions.x === undefined;
            if (drained && (reads += 1) > 3) throw unavailable;
            return value;
          });
        });
      } finally {
        read.mockImplementation(original);
      }
      expect(hook.current.isSessionSaved(id)).toBe(false);
      expect(hook.current.syncFailed).toBe(true);
    });

    it("is made by the reload after a refused save", async () => {
      mockDeleteSavedSession.mockImplementation(async () => {
        mockFetchSavedSessions.mockResolvedValue([]);
        return { deleted: true };
      });
      const hook = await finishSaveAfterUnconfirmedRemoval((_resolve, reject) => reject(new MeetCalApiError("invalid", 400, "")));
      await flushEffects();
      expect(mockDeleteSavedSession).toHaveBeenCalledTimes(1);
      expect(hook.current.isSessionSaved(id)).toBe(false);
      expect(hook.current.isSessionSaved("x")).toBe(false);
      expect(hook.current.syncFailed).toBe(false);
    });
  });

  it("asks once to remove an expired session whose delete the server refuses", async () => {
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockFetchSavedSessions.mockResolvedValue([{ ...apiRow("a"), date: "2000-01-01" }]);
    mockDeleteSavedSession.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (mockDeleteSavedSession.mock.calls.length < 5) throw new MeetCalApiError("invalid", 400, "");
      return { deleted: true };
    });
    const hook = await mountHook();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(mockDeleteSavedSession).toHaveBeenCalledTimes(1);
    expect(hook.current.isSessionSaved("a")).toBe(true);
  });

  it("keeps expired sessions listed, without looping, when their failed deletes are refused later", async () => {
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockFetchSavedSessions.mockResolvedValue(["a", "b"].map((id) => ({ ...apiRow(id), date: "2000-01-01" })));
    const attempts = new Map<string, number>();
    mockDeleteSavedSession.mockImplementation(async (_token: string, id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      if (mockDeleteSavedSession.mock.calls.length > 20) return { deleted: true };
      throw new MeetCalApiError("failed", attempt % 2 === 1 ? 503 : 400, "");
    });
    const hook = await mountHook();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    expect(mockDeleteSavedSession.mock.calls.length).toBeLessThanOrEqual(4);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(hook.current.savedSessions.map(({ id }) => id).sort()).toEqual(["a", "b"]);
  });

  it("still prunes on a refresh that arrives while the list reloads after a refusal", async () => {
    const server = answerFromStoredRows();
    server.set("expired", { ...apiRow("expired"), date: "2000-01-01" });
    const hook = await mountHook();
    expect(hook.current.isSessionSaved("expired")).toBe(true);
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    let release = () => {};
    mockFetchSavedSessions.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve([...server.values()]);
    }));
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    await act(async () => { expect(await hook.current.saveSession(makeSession("n"))).toBe(false); });
    await act(async () => {
      const refresh = hook.current.loadSavedSessions();
      release();
      await refresh;
    });
    await flushEffects();
    expect(hook.current.savedSessions).toEqual([]);
    expect([...server.keys()]).toEqual([]);
  });

  it("says the list is not synced when a refusal cannot reload it for want of a token", async () => {
    const server = answerFromStoredRows();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("x")]));
    await markSessionPut("user_1", makeSession("x"));
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("down", 503, ""));
    const hook = await mountHook();
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    mockPutSavedSession.mockImplementationOnce(async () => {
      server.set("y", apiRow("y"));
      mockGetToken.mockResolvedValue(null);
      return { session_id: "y", updated_at: 1 };
    });
    await act(async () => { await hook.current.saveSession(makeSession("y")); });
    await flushEffects();
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(hook.current.savedSessions.map(({ id }) => id).sort()).toEqual(["x", "y"]);
    expect([...server.keys()]).toEqual(["y"]);
    expect(hook.current.syncFailed).toBe(true);
    mockGetToken.mockResolvedValue(TOKEN);
    await act(async () => { await hook.current.loadSavedSessions(); });
    expect(hook.current.savedSessions.map(({ id }) => id)).toEqual(["y"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it.each(["save", "remove"])("does not say the list is not synced while it reloads after a refused %s", async (action) => {
    const hook = await mountWithTwoMeets();
    const refusal = new MeetCalApiError("invalid", 400, "");
    mockPutSavedSession.mockRejectedValueOnce(refusal);
    mockDeleteSavedSession.mockRejectedValueOnce(refusal);
    let release = () => {};
    mockFetchSavedSessions.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([]); }));
    await act(async () => {
      await (action === "save" ? hook.current.saveSession(makeSession("n")) : hook.current.removeSession("Test-Meet-1-Red"));
    });
    await flushEffects();
    const duringReload = hook.current.syncFailed;
    await act(async () => release());
    await flushEffects();
    expect(duringReload).toBe(false);
    expect(hook.current.syncFailed).toBe(false);
  });

  it.each([true, false])("keeps showing an unconfirmed removal when the list read it interrupted fails (stored: %s)", async (lands) => {
    const hook = await mountWithTwoMeets();
    let fail = () => {};
    mockFetchSavedSessions.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = () => reject(new Error("offline")); }));
    let loading = Promise.resolve();
    await act(async () => { loading = hook.current.loadSavedSessions(); });
    await flushEffects();
    leaveNextWriteUnconfirmed({ lands });
    await act(async () => { expect(await hook.current.removeSession("Test-Meet-1-Red")).toBe(true); });
    await act(async () => { fail(); await loading; });
    expect(hook.current.savedSessions.map(({ id }) => id)).toEqual(["Other-Meet-1-Red"]);
    expect(hook.current.syncFailed).toBe(true);
  });

  it("shows the stored list only after switching accounts while a removal still cannot be stored", async () => {
    const hook = await mountWithTwoMeets();
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    const full = new Error("disk full");
    leaveNextWriteUnconfirmed({ lands: false });
    await act(async () => { await hook.current.removeSession("Test-Meet-1-Red"); });
    write.mockImplementation(async () => { throw full; });
    try {
      await act(async () => hook.current.loadSavedSessions());
      expect(hook.current.savedSessions.map(({ id }) => id)).toEqual(["Other-Meet-1-Red"]);
      expect(hook.current.syncFailed).toBe(true);
      for (const id of ["user_2", "user_1"]) {
        mockClerkUser = { id };
        mockGetToken.mockResolvedValue(jwtFor(id));
        await hook.rerender();
        await flushEffects();
      }
      expect(hook.current.savedSessions).toHaveLength(2);
      expect(hook.current.syncFailed).toBe(true);
    } finally {
      write.mockImplementation(original);
    }
    mockDeleteSavedSession.mockImplementation(async () => {
      mockFetchSavedSessions.mockResolvedValue([{ ...apiRow("Other-Meet-1-Red"), meet: OTHER_MEET }]);
      return { deleted: true };
    });
    await act(async () => hook.current.loadSavedSessions());
    expect(hook.current.savedSessions.map(({ id }) => id)).toEqual(["Other-Meet-1-Red"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it.each(["save", "remove"])("puts the server's list back after a refused %s whose clearing storage could not confirm", async (action) => {
    const server = answerFromStoredRows();
    server.set("s", apiRow("s"));
    const hook = await mountHook();
    const refuse = async () => {
      leaveNextWriteUnconfirmed({ lands: true, failedReads: 4 });
      throw new MeetCalApiError("invalid", 400, "");
    };
    mockPutSavedSession.mockImplementationOnce(refuse);
    mockDeleteSavedSession.mockImplementationOnce(refuse);
    await act(async () => {
      await (action === "save" ? hook.current.saveSession(makeSession("n")) : hook.current.removeSession("s"));
    });
    await flushEffects();
    expect(hook.current.savedSessions.map(({ id }) => id)).toEqual(["s"]);
    expect(hook.current.syncFailed).toBe(false);
    expect((await readOutbox("user_1")).refusedRev).toBeUndefined();
  });

  it.each([true, false])("still says an unconfirmed removal is not synced after an action that sends nothing (stored: %s)", async (lands) => {
    const server = answerFromStoredRows();
    server.set("s", apiRow("s"));
    const hook = await mountHook();
    leaveNextWriteUnconfirmed({ lands });
    await act(async () => { await hook.current.removeSession("s"); });
    await act(async () => { await hook.current.removeSession("not listed"); });
    expect([...server.keys()]).toEqual(["s"]);
    expect(hook.current.syncFailed).toBe(true);
    await act(async () => hook.current.loadSavedSessions());
    expect([...server.keys()]).toEqual([]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("does not say an earlier refusal is not synced when sign-in lands while the queue is read", async () => {
    await AsyncStorage.setItem("@saved_sessions_outbox_seeded_user_1", "1");
    await markSessionPut("user_1", makeSession("x"));
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    await flushOutbox("user_1", async () => TOKEN);
    mockClerkUser = null;
    const read = jest.mocked(AsyncStorage.getItem);
    const original = read.getMockImplementation()!;
    const queueRead = deferred();
    let reads = 0;
    read.mockImplementation(async (key) => {
      if (key === getSavedSessionsOutboxKey("user_1") && (reads += 1) === 2) await queueRead.promise;
      return original(key);
    });
    const list = deferred<ReturnType<typeof apiRow>[]>();
    mockFetchSavedSessions.mockReturnValueOnce(list.promise);
    try {
      const hook = await mountHook();
      mockClerkUser = { id: "user_1" };
      await hook.rerender();
      await act(async () => queueRead.resolve());
      await flushEffects();
      const duringLoad = hook.current.syncFailed;
      await act(async () => list.resolve([]));
      await flushEffects();
      expect(duringLoad).toBe(false);
      expect(hook.current.syncFailed).toBe(false);
    } finally {
      read.mockImplementation(original);
    }
  });

  it("says a refused save is not synced after the app is killed before its list reloads", async () => {
    await AsyncStorage.setItem("@saved_sessions_outbox_seeded_user_1", "1");
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("x")]));
    await markSessionPut("user_1", makeSession("x"));
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    await flushOutbox("user_1", async () => TOKEN);
    mockClerkUser = null;
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "Date", "performance"] });
    let hook: Awaited<ReturnType<typeof mountHook>>;
    try {
      hook = await mountHook();
      await act(async () => { await jest.advanceTimersByTimeAsync(SIGN_IN_GRACE_MS); });
    } finally {
      jest.useRealTimers();
    }
    expect(hook.current.isSessionSaved("x")).toBe(true);
    expect(hook.current.syncFailed).toBe(true);
    mockClerkUser = { id: "user_1" };
    await hook.rerender();
    await flushEffects();
    expect(hook.current.isSessionSaved("x")).toBe(false);
    expect(hook.current.syncFailed).toBe(false);
    expect((await readOutbox("user_1")).refusedRev).toBeUndefined();
  });

  it("takes a refused save off the list when the refusal arrives while pruning", async () => {
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    const expired = { ...apiRow("expired"), date: "2000-01-01" };
    mockFetchSavedSessions.mockResolvedValue([expired]);
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("n")]));
    await markSessionPut("user_1", makeSession("n"));
    mockPutSavedSession
      .mockRejectedValueOnce(new MeetCalApiError("down", 503, ""))
      .mockRejectedValueOnce(new MeetCalApiError("too many", 400, ""));
    mockDeleteSavedSession.mockImplementation(async () => {
      mockFetchSavedSessions.mockResolvedValue([]);
      return { deleted: true };
    });
    const hook = await mountHook();
    await flushEffects();
    expect(mockPutSavedSession).toHaveBeenCalledTimes(2);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(hook.current.savedSessions).toEqual([]);
  });

  it.each(["save", "remove"])("asks the watch to keep a %s that storage could not confirm", async (action) => {
    const hook = await mountWithTwoMeets();
    const error = new Error("storage unavailable");
    jest.mocked(AsyncStorage.setItem).mockImplementationOnce(async () => {
      const read = jest.mocked(AsyncStorage.getItem);
      for (let i = 0; i < 3; i += 1) read.mockRejectedValueOnce(error);
      throw error;
    });
    const editedAtMs = Date.now();
    const apply = () => action === "save"
      ? hook.current.saveSession(makeSession("n"), { editedAtMs })
      : hook.current.removeSession("Test-Meet-1-Red", { editedAtMs });
    await act(async () => { expect(await apply()).toBe(false); });
    await act(async () => { expect(await apply()).toBe(true); });
    expect(mockPutSavedSession.mock.calls.length + mockDeleteSavedSession.mock.calls.length).toBe(1);
  });

  it("still sends saves when only the times of the edits cannot be stored", async () => {
    const hook = await mountHook();
    const write = jest.mocked(AsyncStorage.setItem);
    const original = write.getMockImplementation()!;
    write.mockImplementation(async (key, value) => {
      if (key === getSessionEditTimesKey("user_1")) throw new Error("disk full");
      return original(key, value);
    });
    try {
      await act(async () => { expect(await hook.current.saveSession(makeSession("a"))).toBe(true); });
      expect(hook.current.syncFailed).toBe(true);
      await act(async () => { expect(await hook.current.saveSession(makeSession("b"))).toBe(true); });
      mockFetchSavedSessions.mockResolvedValue([apiRow("a"), apiRow("b")]);
      await act(async () => hook.current.loadSavedSessions());
    } finally {
      write.mockImplementation(original);
    }
    expect(mockPutSavedSession.mock.calls.map(([, id]) => id)).toEqual(["a", "b"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("lists a save an older build queued but never added to the list", async () => {
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("listed")]));
    await AsyncStorage.setItem(getSavedSessionsOutboxKey("user_1"), JSON.stringify({
      sessions: { queued: { op: "put", rev: 5, meet: "Test Meet", session: makeSession("queued") } }, resets: {}, nextRev: 6,
    }));
    const hook = await mountHook();
    expect(hook.current.savedSessions.map((row) => row.id)).toEqual(["listed", "queued"]);
  });

  it.each([undefined, "Test Meet"])("still sends an offline meet reset when a later reset of %s is refused", async (later) => {
    const hook = await mountWithTwoMeets();
    mockGetToken.mockResolvedValue(null);
    await act(async () => { await hook.current.resetAllSessions("Test Meet" as never); });
    mockGetToken.mockResolvedValue(TOKEN);
    mockDeleteSavedSessions.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    mockFetchSavedSessions.mockRejectedValue(new Error("offline"));
    await act(async () => { expect(await hook.current.resetAllSessions(later as never)).toBe(false); });
    await flushEffects();
    expect(mockDeleteSavedSessions.mock.calls.map(([, meet]) => meet)).toEqual([later, "Test Meet"]);
    expect(hook.current.savedSessions.map((row) => row.id)).toEqual(["Other-Meet-1-Red"]);
  });

  it.each([
    { refused: 2, sent: ["v3", "v2", "v1"], listed: "v1" },
    { refused: 1, sent: ["v3", "v2"], listed: "v2" },
    { refused: 0, sent: ["v3"], listed: "v3" },
  ])("falls back through earlier offline saves when $refused of the later ones are refused", async ({ refused, sent, listed }) => {
    const hook = await mountHook();
    mockGetToken.mockResolvedValue(null);
    for (const notes of ["v1", "v2"]) {
      await act(async () => { await hook.current.saveSession(makeSession("a", { notes })); });
    }
    mockGetToken.mockResolvedValue(TOKEN);
    const rows = answerFromStoredRows();
    const accept = mockPutSavedSession.getMockImplementation()!;
    mockPutSavedSession.mockImplementation(async (token, id, body, revision) => {
      if (mockPutSavedSession.mock.calls.length <= refused) throw new MeetCalApiError("invalid", 400, "");
      const answer = await accept(token, id, body, revision);
      rows.set(id, { ...rows.get(id)!, notes: body.notes ?? null } as never);
      return answer;
    });
    await act(async () => { await hook.current.saveSession(makeSession("a", { notes: "v3" })); });
    await flushEffects();
    expect(mockPutSavedSession.mock.calls.map(([, , body]) => body.notes)).toEqual(sent);
    expect(hook.current.savedSessions.map((row) => row.notes)).toEqual([listed]);
    expect(await readOutbox("user_1")).toMatchObject({ sessions: {}, displaced: [] });
  });

  it("still loads when the list of rows from before the outbox is damaged", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("a")]));
    await AsyncStorage.setItem("@saved_sessions_outbox_seeded_user_1", "[\"a");
    mockFetchSavedSessions.mockResolvedValue([apiRow("b")]);
    const hook = await mountHook();
    expect(hook.current.savedSessions.map((row) => row.id)).toEqual(["b"]);
    expect(hook.current.syncFailed).toBe(false);
  });

  it("reinstates an offline save when the reset that replaced it is refused", async () => {
    const hook = await mountHook();
    mockPutSavedSession.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await hook.current.saveSession(makeSession("a")); });
    mockDeleteSavedSessions.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    await act(async () => { expect(await hook.current.resetAllSessions()).toBe(false); });
    expect(mockPutSavedSession.mock.calls).toHaveLength(2);
    expect(mockPutSavedSession.mock.calls[1]).toEqual(mockPutSavedSession.mock.calls[0]);
    mockFetchSavedSessions.mockResolvedValue([apiRow("a")]);
    await act(async () => hook.current.loadSavedSessions());
    expect(hook.current.isSessionSaved("a")).toBe(true);
  });

  it("replays the pending delete rather than its older save after reset refusal", async () => {
    const hook = await mountWithTwoMeets();
    mockGetToken.mockResolvedValue(null);
    await act(async () => {
      await hook.current.saveSession(makeSession("a"));
      await hook.current.removeSession("a");
    });
    mockGetToken.mockResolvedValue(TOKEN);
    mockDeleteSavedSessions.mockRejectedValueOnce(new MeetCalApiError("invalid", 400, ""));
    await act(async () => { expect(await hook.current.resetAllSessions("Test Meet")).toBe(false); });
    expect(mockDeleteSavedSession).toHaveBeenCalledWith(TOKEN, "a", WRITE_REVISION);
    expect(mockPutSavedSession).not.toHaveBeenCalled();
    expect(hook.current.isSessionSaved("a")).toBe(false);
    expect(hook.current.savedSessions).toHaveLength(2);
  });

  it.each(["published", "unavailable", "unknown between accounts"])("clears external state when new reads fail after a switch (%s)", async (initial) => {
    const published = initial !== "unavailable";
    const read = jest.mocked(AsyncStorage.getItem);
    const original = read.getMockImplementation()!;
    if (!published) read.mockImplementation(async (key) => {
      if (key === SESSION_KEY) throw new Error("unavailable");
      return original(key);
    });
    const hook = published ? await mountWithTwoMeets() : await mountHook();
    const stale = hook.current.resetAllSessions;
    mockListScheduled.mockResolvedValue([{ identifier: "Test-Meet-1-Red", data: { kind: "session-reminder" } }]);
    if (initial === "unknown between accounts") {
      mockClerkUser = null;
      jest.requireMock("@/lib/authCache").getCachedAuthState.mockResolvedValueOnce(null);
      await hook.rerender();
      expect(hook.current).toMatchObject({ userId: null, isUserConfirmed: false });
      expect(mockCancelNotification).not.toHaveBeenCalled();
      jest.mocked(clearSavedWidget).mockClear();
    }
    mockClerkUser = { id: "user_2" };
    mockGetToken.mockResolvedValue(jwtFor("user_2"));
    read.mockImplementation(async (key) => {
      if (key === "@saved_sessions_user_2") throw new Error("unavailable");
      return original(key);
    });
    try {
      await hook.rerender();
      expect(hook.current.savedSessions).toEqual([]);
      expect(clearSavedWidget).toHaveBeenCalled();
      expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
      expect(await stale()).toBe(false);
      expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    } finally {
      read.mockImplementation(original);
    }
    mockFetchSavedSessions.mockResolvedValue([apiRow("mine")]);
    await act(async () => hook.current.loadSavedSessions());
    expect(hook.current.savedSessions.map((row) => row.id)).toEqual(["mine"]);
  });

  it("refuses a batch with an invalid last row without queueing its valid prefix", async () => {
    const hook = await mountHook();
    const invalid = { ...itemAt(ATHLETES, 0), session: { number: 0, platform: "Blue" } };
    await act(async () => {
      expect(await hook.current.saveAllFromAthletes([...ATHLETES, invalid], "Test Meet", SCHEDULE)).toEqual({ total: 4, saved: 0 });
    });
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    expect(hook.current.savedSessions).toEqual([]);
  });

  it("resets one meet: only that meet's rows go, locally and on the server", async () => {
    const hook = await mountWithTwoMeets();
    let ok = false;
    await act(async () => {
      ok = await hook.current.resetAllSessions("Test Meet" as never);
    });

    expect(ok).toBe(true);
    expect(mockDeleteSavedSessions).toHaveBeenCalledWith(TOKEN, "Test Meet", WRITE_REVISION);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Other-Meet-1-Red"]);
    const stored = JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]");
    expect(stored.map((s: { id: string }) => s.id)).toEqual(["Other-Meet-1-Red"]);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("resets every meet with one unscoped DELETE", async () => {
    const hook = await mountWithTwoMeets();

    await act(async () => {
      await hook.current.resetAllSessions();
    });

    expect(mockDeleteSavedSessions).toHaveBeenCalledTimes(1);
    expect(mockDeleteSavedSessions).toHaveBeenCalledWith(TOKEN, undefined, WRITE_REVISION);
    expect(hook.current.savedSessions).toEqual([]);
  });

  it("keeps an offline reset queued so the next reconcile cannot bring the rows back", async () => {
    const hook = await mountWithTwoMeets();
    mockDeleteSavedSessions.mockRejectedValue(new Error("Network request failed"));

    let ok = false;
    await act(async () => {
      ok = await hook.current.resetAllSessions("Test Meet" as never);
    });
    expect(ok).toBe(true);
    expect((await readOutbox("user_1")).resets["Test Meet"]).toBeDefined();

    await act(async () => {
      await hook.current.loadSavedSessions();
    });
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Other-Meet-1-Red"]);
  });

  it("keeps a removal queued when the DELETE fails with a 5xx, and still cancels the reminder", async () => {
    const hook = await mountHook();
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });
    mockDeleteSavedSession.mockRejectedValue(new MeetCalApiError("down", 503, ""));

    let ok = false;
    await act(async () => {
      ok = await hook.current.removeSession("Test-Meet-1-Red");
    });

    expect(ok).toBe(true);
    expect(hook.current.savedSessions).toEqual([]);
    expect((await readOutbox("user_1")).sessions["Test-Meet-1-Red"]).toMatchObject({ op: "delete" });
    expect(mockDeleteSavedSession).toHaveBeenCalledWith(TOKEN, "Test-Meet-1-Red", WRITE_REVISION);
  });

  it("does not write anything without a signed-in user", async () => {
    mockClerkUser = null;
    const { getCachedAuthState } = jest.requireMock("@/lib/authCache") as {
      getCachedAuthState: jest.Mock;
    };
    getCachedAuthState.mockResolvedValueOnce(null);
    const hook = await mountHook();

    let results: boolean[] = [];
    await act(async () => {
      results = [
        await hook.current.saveSession(makeSession("Test-Meet-1-Red")),
        await hook.current.removeSession("Test-Meet-1-Red"),
        await hook.current.resetAllSessions(),
      ];
    });

    expect(results).toEqual([false, false, false]);
    expect(mockPutSavedSession).not.toHaveBeenCalled();
    expect(mockDeleteSavedSessions).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it("falls back to the downloaded schedule when the schedule fetch fails", async () => {
    mockServerSchedule.mockRejectedValue(new Error("offline"));
    mockStoredSchedule.mockResolvedValue(SCHEDULE);
    const hook = await mountHook();

    let ok = false;
    await act(async () => {
      ok = (await hook.current.saveAllFromAthletes(ATHLETES, "Test Meet" as never)).saved === 3;
    });

    expect(ok).toBe(true);
    expect(mockStoredSchedule).toHaveBeenCalledWith("Test Meet");
    expect(hook.current.savedSessions.map((s) => [s.sessionNumber, s.date, s.startTime])).toEqual([
      [1, "2099-06-20", "10:00 AM"],
      [2, "2099-06-20", "10:00 AM"],
      [3, "2099-06-20", "10:00 AM"],
    ]);
  });

  it("reports a partial batch failure but keeps the rows the server accepted", async () => {
    mockPutSavedSession.mockImplementation(async (_token, id) => {
      if (id.endsWith("-2-Red")) {
        throw new MeetCalApiError("too many saved sessions", 400, "");
      }
      return { session_id: id, updated_at: 1 };
    });
    const hook = await mountHook();
    mockFetchSavedSessions.mockRejectedValueOnce(new Error("offline"));

    let result = { total: 0, saved: 0 };
    await act(async () => {
      result = await hook.current.saveAllFromAthletes(ATHLETES, "Test Meet" as never, SCHEDULE);
    });

    expect(result).toEqual({ total: 3, saved: 2 });
    expect(hook.current.savedSessions.map((s) => s.sessionNumber).sort()).toEqual([1, 3]);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });
});

describe("signed-out Clerk and the cached user", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
  });

  it("drops the cached user's sessions and widget once Clerk loads signed out online", async () => {
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);

    mockClerkLoaded = true;
    await hook.rerender();

    expect(hook.current.savedSessions).toEqual([]);
    expect(clearSavedWidget).toHaveBeenCalled();
  });

  it("clears reminders after restarting offline with a stored sign-out before Clerk answers", async () => {
    jest.requireMock("@/lib/authCache").getCachedAuthState.mockResolvedValueOnce({ isSignedIn: false, timestamp: Date.now() });
    mockIsNetworkAvailable.mockResolvedValue(false);
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-1-Red", data: { kind: "session-reminder", triggerAtMs: 1 } },
    ]);
    const hook = await mountHook();
    expect(hook.current).toMatchObject({ userId: null, isUserConfirmed: true, savedSessions: [] });
    expect(clearSavedWidget).toHaveBeenCalled();
    expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
  });

  it("cancels reminders and refuses an old save callback after an explicit offline sign-out", async () => {
    mockClerkLoaded = true;
    mockIsNetworkAvailable.mockResolvedValue(false);
    const hook = await mountHook();
    const { authSignedOut } = jest.requireMock("@/lib/authCache");
    const save = hook.current.saveSession;
    expect(hook.current.savedSessions).toHaveLength(1);
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-1-Red", data: { kind: "session-reminder", triggerAtMs: 1 } },
    ]);
    try {
      await act(async () => { authSignedOut.set(true); });
      await flushEffects();
      expect(hook.current).toMatchObject({ userId: null, isUserConfirmed: true, savedSessions: [] });
      expect(clearSavedWidget).toHaveBeenCalled();
      expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
      expect(await save(makeSession("after-sign-out"))).toBe(false);
      expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
    } finally {
      await act(async () => { authSignedOut.set(false); });
    }
  });

  it.each([false, null])("keeps the cached user with connectivity %s, then drops them when the network returns", async (status) => {
    mockIsNetworkAvailable.mockResolvedValue(status);
    mockClerkLoaded = true;
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);
    expect(clearSavedWidget).not.toHaveBeenCalled();

    mockIsNetworkAvailable.mockResolvedValue(true);
    await act(async () => {
      setConnected(true);
    });
    await flushEffects();

    expect(hook.current.savedSessions).toEqual([]);
  });

  it("keeps an unverified owner's sessions read-only until an explicit offline report", async () => {
    mockClerkLoaded = true;
    mockIsNetworkAvailable.mockResolvedValue(null);
    const hook = await mountHook();
    expect(hook.current.isUserConfirmed).toBe(false);
    expect(hook.current.savedSessions).toHaveLength(1);
    const stored = await AsyncStorage.getItem(SESSION_KEY);
    const pending = await AsyncStorage.getItem(getSavedSessionsOutboxKey("user_1"));
    await act(async () => {
      expect(await hook.current.saveSession(makeSession("new"))).toBe(false);
      expect(await hook.current.removeSession("Test-Meet-1-Red")).toBe(false);
      expect(await hook.current.resetAllSessions()).toBe(false);
    });
    expect(await AsyncStorage.getItem(SESSION_KEY)).toBe(stored);
    expect(await AsyncStorage.getItem(getSavedSessionsOutboxKey("user_1"))).toBe(pending);
    expect(mockPutSavedSession).not.toHaveBeenCalled();
    expect(mockDeleteSavedSession).not.toHaveBeenCalled();
    mockIsNetworkAvailable.mockResolvedValue(false);
    await act(async () => setConnected(false));
    await flushEffects();
    expect(hook.current.isUserConfirmed).toBe(true);
    await act(async () => { expect(await hook.current.saveSession(makeSession("new"))).toBe(true); });
    expect(await AsyncStorage.getItem(getSavedSessionsOutboxKey("user_1"))).not.toBe(pending);
    const offlineEdits = await AsyncStorage.getItem(getSavedSessionsOutboxKey("user_1"));
    const checking = deferred<null>();
    mockIsNetworkAvailable.mockReturnValue(checking.promise);
    await act(async () => setConnected(null));
    expect(hook.current.isUserConfirmed).toBe(false);
    await act(async () => { expect(await hook.current.removeSession("new")).toBe(false); });
    await act(async () => checking.resolve(null));
    expect(hook.current.isUserConfirmed).toBe(false);
    expect(await AsyncStorage.getItem(getSavedSessionsOutboxKey("user_1"))).toBe(offlineEdits);
    mockIsNetworkAvailable.mockResolvedValue(false);
    await act(async () => setConnected(false));
    await flushEffects();
    expect(hook.current.isUserConfirmed).toBe(true);
  });

  it("blanks a deleted account's sessions and widget at once, even offline with the cached user active (#250)", async () => {
    mockIsNetworkAvailable.mockResolvedValue(false);
    mockClerkLoaded = true;
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);
    (clearSavedWidget as jest.Mock).mockClear();

    await act(async () => {
      await promised(localUserDataCleared("user_1"));
    });
    await flushEffects();

    expect(hook.current.savedSessions).toEqual([]);
    expect(clearSavedWidget).toHaveBeenCalled();
    expect(await AsyncStorage.getItem(SESSION_KEY)).toBeNull();
    clearAccountDeleted("user_1");
  });
});

describe("session reminders follow the saved list", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockClerkUser = { id: "user_1" };
    mockGetToken.mockResolvedValue(TOKEN);
    mockPutSavedSession.mockReset();
    mockPutSavedSession.mockImplementation(async (_token, id) => ({
      session_id: id,
      updated_at: 1,
    }));
    mockDeleteSavedSessions.mockReset();
    mockDeleteSavedSessions.mockResolvedValue({ deleted_count: 1 });
    mockFetchSavedSessions.mockReset();
    mockFetchSavedSessions.mockResolvedValue([]);
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: false });
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("schedules reminders for sessions saved on another device", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);

    await mountHook();

    expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
    expect(itemAt(mockScheduleNotification.mock.calls, 0)[3]).toBe("Test-Meet-1-Red");
  });

  it("schedules the saved sessions' reminders when reminders are turned on", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "false");
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    await mountHook();
    expect(mockScheduleNotification).not.toHaveBeenCalled();

    await act(async () => {
      await promised(remindersSet(true));
    });
    await flushEffects();

    expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
  });

  it("gives a free user no reminders", async () => {
    mockIsSubscribed = false;
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);

    await mountHook();

    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it("cancels the previous user's reminders on sign-out", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    const hook = await mountHook();
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-1-Red", data: { kind: "session-reminder", triggerAtMs: 1 } },
    ]);

    mockClerkUser = null;
    mockClerkLoaded = true;
    const { getCachedAuthState } = jest.requireMock("@/lib/authCache");
    getCachedAuthState.mockResolvedValueOnce({ isSignedIn: false, userId: null });
    await hook.rerender();

    expect(hook.current.savedSessions).toEqual([]);
    expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
  });

  it("keeps reminders through a cold start with an expired auth hint until Clerk answers", async () => {
    mockClerkUser = null;
    const { getCachedAuthState } = jest.requireMock("@/lib/authCache");
    getCachedAuthState.mockResolvedValue(null);
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-1-Red", data: { kind: "session-reminder", triggerAtMs: 1 } },
    ]);
    try {
      const hook = await mountHook();
      expect(mockCancelNotification).not.toHaveBeenCalled();
      expect(hook.current).toMatchObject({ userId: null, isLoading: false, isUserConfirmed: false });

      mockIsNetworkAvailable.mockResolvedValue(null);
      mockClerkLoaded = true;
      await hook.rerender();
      expect(hook.current.isUserConfirmed).toBe(false);
      expect(mockCancelNotification).not.toHaveBeenCalled();

      mockIsNetworkAvailable.mockResolvedValue(true);
      await act(async () => setConnected(true));
      await flushEffects();
      expect(hook.current.isUserConfirmed).toBe(true);
      expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
    } finally {
      getCachedAuthState.mockResolvedValue({ isSignedIn: true, userId: "user_1" });
    }
  });
});

describe("start times from the current schedule", () => {
  const mockSyncSavedWidget = syncSavedWidget as jest.MockedFunction<typeof syncSavedWidget>;
  const MOVED = [
    {
      date: "June 20, 2099",
      fullDate: "2099-06-20",
      sessions: [
        {
          id: "Test Meet-1",
          number: 1,
          startTime: "2:00 PM",
          weighInTime: "12:00 PM",
          platforms: [{ platform: "Red", weightClass: "71kg", platformStartTime: "2:00 PM" }],
        },
      ],
    },
  ];

  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
  });

  afterEach(() => {
    mockSelectedMeet = null;
  });

  it("hands the widget and the screens the moved time, not the one saved", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockSelectedMeet = "Test Meet";
    mockSelectedMeetSchedule = MOVED;

    const hook = await mountHook();

    expect(hook.current.savedSessions[0]).toMatchObject({
      startTime: "2:00 PM",
      weighInTime: "12:00 PM",
    });
    const [, widgetSessions] = mockSyncSavedWidget.mock.calls.at(-1) ?? [];
    expect(widgetSessions?.[0]?.startTime).toBe("2:00 PM");
    const stored = JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]");
    expect(stored[0].startTime).toBe("10:00 AM");
  });
});

describe("sync failures", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockClerkUser = { id: "user_1" };
    mockGetToken.mockResolvedValue(TOKEN);
    mockFetchSavedSessions.mockReset();
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("says the list is the device's copy after a 5xx, and clears it once the server answers", async () => {
    mockFetchSavedSessions.mockRejectedValueOnce(new MeetCalApiError("down", 503, ""));
    const hook = await mountHook();
    expect(hook.current.syncFailed).toBe(true);
    expect(hook.current.authExpired).toBe(false);

    mockFetchSavedSessions.mockResolvedValue([]);
    await act(async () => {
      await hook.current.loadSavedSessions();
    });

    expect(hook.current.syncFailed).toBe(false);
  });

  it("treats a Clerk token failure as a sync failure", async () => {
    mockGetToken.mockRejectedValueOnce(new Error("offline"));
    const hook = await mountHook();
    expect(hook.current.syncFailed).toBe(true);
    expect(mockFetchSavedSessions).not.toHaveBeenCalled();
  });

  it("treats a network failure as a sync failure too", async () => {
    mockFetchSavedSessions.mockRejectedValueOnce(new Error("Network request failed"));
    const hook = await mountHook();
    expect(hook.current.syncFailed).toBe(true);
  });
});

describe("saved widget sync", () => {
  const mockSyncSavedWidget = syncSavedWidget as jest.MockedFunction<typeof syncSavedWidget>;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
  });

  afterEach(() => {
    mockSelectedMeet = null;
    mockFetchMeetByName.mockImplementation((async () => ({
      time: { timeZoneIdentifier: "America/New_York" },
    })) as never);
  });

  it("does not let a slow config lookup for the previous meet repaint the widget", async () => {
    let resolveMeetA: (value: unknown) => void = () => {};
    mockFetchMeetByName.mockImplementation(((meet: string) =>
      meet === "Meet A"
        ? new Promise((resolve) => {
            resolveMeetA = resolve;
          })
        : Promise.resolve({ time: { timeZoneIdentifier: "America/Denver" } })) as never);

    mockSelectedMeet = "Meet A";
    const hook = await mountHook();
    mockSelectedMeet = "Meet B";
    await hook.rerender();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet B", expect.any(Array), "America/Denver");

    await act(async () => {
      resolveMeetA({ time: { timeZoneIdentifier: "America/New_York" } });
    });
    await flushEffects();

    expect(mockSyncSavedWidget.mock.calls.some(([meet]) => meet === "Meet A")).toBe(false);
    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet B", expect.any(Array), "America/Denver");
  });

  it("logs a widget that cannot be written, and nothing else fails", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("no widget module");
    mockSyncSavedWidget.mockImplementationOnce(() => { throw failure; });
    mockSelectedMeet = "Meet C";
    await mountHook();
    expect(errorSpy).toHaveBeenCalledWith("Error syncing the saved-sessions widget:", failure);
    errorSpy.mockRestore();
  });

  it("still updates the widget with no zone when the meet config cannot be read", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockFetchMeetByName.mockRejectedValue(new Error("Meet not found"));
    mockSelectedMeet = "Meet C";
    await mountHook();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet C", expect.any(Array), null);
    expect(reindexAppEntities).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("keeps the meet's last known zone when a later config lookup fails", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockFetchMeetByName.mockResolvedValue({ time: { timeZoneIdentifier: "America/Denver" } } as never);
    mockSelectedMeet = "Meet F";
    const hook = await mountHook();
    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet F", expect.any(Array), "America/Denver");

    mockSelectedMeet = "Meet G";
    await hook.rerender();
    clearMeetConfigCache();
    mockFetchMeetByName.mockRejectedValue(new Error("offline"));
    mockSelectedMeet = "Meet F";
    await hook.rerender();
    await flushEffects();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet F", expect.any(Array), "America/Denver");
    warnSpy.mockRestore();
  });

  it("passes no zone when the meet config has none", async () => {
    mockFetchMeetByName.mockResolvedValue({ time: { timeZoneIdentifier: "" } } as never);
    mockSelectedMeet = "Meet D";
    await mountHook();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet D", expect.any(Array), null);
  });

  it("passes no zone for a meet whose zone is unknown, not the Eastern fallback", async () => {
    mockFetchMeetByName.mockResolvedValue({
      time: { timeZone: "", timeZoneIdentifier: "America/New_York" },
      timeZoneUnknown: true,
    } as never);
    mockSelectedMeet = "Meet E";
    await mountHook();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet E", expect.any(Array), null);
  });
});

describe("saved widget at launch", () => {
  const mockSyncSavedWidget = syncSavedWidget as jest.MockedFunction<typeof syncSavedWidget>;
  const mockClearSavedWidget = clearSavedWidget as jest.MockedFunction<typeof clearSavedWidget>;
  const mockReindexAppEntities = reindexAppEntities as jest.MockedFunction<
    typeof reindexAppEntities
  >;

  const widgetWrites = () =>
    mockSyncSavedWidget.mock.calls.map(([meet, sessions]) => ({
      meet,
      sessionIds: sessions.map((session) => session.id),
    }));

  function holdStoredSessions(): () => Promise<void> {
    const getItem = AsyncStorage.getItem as jest.MockedFunction<typeof AsyncStorage.getItem>;
    const readStorage = getItem.getMockImplementation()!;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    getItem.mockImplementation(async (key) => {
      if (key === SESSION_KEY) await held;
      return readStorage(key);
    });
    restoreStorage = () => getItem.mockImplementation(readStorage);
    return async () => {
      release();
      await flushEffects();
    };
  }
  let restoreStorage = () => {};
  let releaseToken = () => {};

  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = { id: "user_1" };
    mockClerkLoaded = true;
    mockGetToken.mockReset();
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
  });

  afterEach(async () => {
    restoreStorage();
    restoreStorage = () => {};
    releaseToken();
    releaseToken = () => {};
    await flushEffects();
    mockSelectedMeet = null;
    mockIsLoadingMeets = false;
    mockIsResolvingStoredMeet = false;
    mockGetToken.mockReset();
    mockGetToken.mockResolvedValue(null);
  });

  it("leaves the last widget alone until the meet is known", async () => {
    mockIsLoadingMeets = true;
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);
    expect(widgetWrites()).toEqual([]);
    expect(mockReindexAppEntities).not.toHaveBeenCalled();

    mockSelectedMeet = "Test Meet";
    await hook.rerender();

    expect(widgetWrites()).toEqual([{ meet: "Test Meet", sessionIds: ["Test-Meet-1-Red"] }]);
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(1);

    mockIsLoadingMeets = false;
    await hook.rerender();
    expect(widgetWrites()).toHaveLength(1);
  });

  it("leaves the last widget alone until the stored sessions are read", async () => {
    const releaseStoredSessions = holdStoredSessions();
    mockSelectedMeet = "Test Meet";
    await mountHook();
    expect(widgetWrites()).toEqual([]);
    expect(mockReindexAppEntities).not.toHaveBeenCalled();

    await releaseStoredSessions();

    expect(widgetWrites()).toEqual([{ meet: "Test Meet", sessionIds: ["Test-Meet-1-Red"] }]);
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(1);
  });

  it("does not blank the widget while the stored meet is still being looked up", async () => {
    mockIsResolvingStoredMeet = true;
    const hook = await mountHook();
    expect(widgetWrites()).toEqual([]);

    mockSelectedMeet = "Test Meet";
    mockIsResolvingStoredMeet = false;
    await hook.rerender();

    expect(widgetWrites()).toEqual([{ meet: "Test Meet", sessionIds: ["Test-Meet-1-Red"] }]);
  });

  it("writes stored sessions and later removals while Clerk's token never arrives", async () => {
    mockGetToken.mockReturnValue(
      new Promise((resolve) => {
        releaseToken = () => resolve(null);
      }),
    );
    mockSelectedMeet = "Test Meet";
    const hook = await mountHook();
    expect(hook.current.isLoading).toBe(true);
    expect(widgetWrites()).toEqual([{ meet: "Test Meet", sessionIds: ["Test-Meet-1-Red"] }]);

    await act(async () => {
      void hook.current.removeSession("Test-Meet-1-Red");
    });
    await flushEffects();

    expect(hook.current.isLoading).toBe(true);
    expect(widgetWrites().at(-1)).toEqual({ meet: "Test Meet", sessionIds: [] });
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(widgetWrites().length);
  });

  it("clears the widget when signed out, then writes the meet with no sessions", async () => {
    mockClerkUser = null;
    mockSelectedMeet = "Test Meet";
    await mountHook();

    expect(mockClearSavedWidget).toHaveBeenCalled();
    expect(widgetWrites()).toEqual([{ meet: "Test Meet", sessionIds: [] }]);
    expect(itemAt(mockClearSavedWidget.mock.invocationCallOrder, 0)).toBeLessThan(
      itemAt(mockSyncSavedWidget.mock.invocationCallOrder, 0),
    );
  });

  it("clears the widget and reindexes when signed out, even if the meets never load", async () => {
    mockClerkUser = null;
    mockIsLoadingMeets = true;
    await mountHook();

    expect(mockClearSavedWidget).toHaveBeenCalledTimes(1);
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(1);
    expect(widgetWrites()).toEqual([]);
  });

  it("clears a deleted account's widget at once, before the meet is known", async () => {
    mockIsLoadingMeets = true;
    await mountHook();
    expect(mockClearSavedWidget).not.toHaveBeenCalled();

    await act(async () => {
      await promised(localUserDataCleared("user_1"));
    });

    clearAccountDeleted("user_1");
    expect(mockClearSavedWidget).toHaveBeenCalledTimes(1);
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(1);
    expect(widgetWrites()).toEqual([]);
  });

  it("writes the empty state once when the meets load and there is none to select", async () => {
    mockIsLoadingMeets = true;
    const hook = await mountHook();
    expect(widgetWrites()).toEqual([]);

    mockIsLoadingMeets = false;
    await hook.rerender();
    await hook.rerender();

    expect(mockSyncSavedWidget).toHaveBeenCalledTimes(1);
    expect(mockSyncSavedWidget.mock.calls[0]?.[0]).toBeNull();
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(1);
  });

  it("writes the newly selected meet after a switch", async () => {
    mockSelectedMeet = "Test Meet";
    const hook = await mountHook();

    mockSelectedMeet = "Other Meet";
    await hook.rerender();

    expect(widgetWrites().map(({ meet }) => meet)).toEqual(["Test Meet", "Other Meet"]);
    expect(mockReindexAppEntities).toHaveBeenCalledTimes(2);
  });
});

describe("other devices' changes reach the list on resume (#399)", () => {
  let appStateListeners: ((state: AppStateStatus) => void)[] = [];
  let now = Date.UTC(2026, 9, 12, 12);

  async function resumeAfter(ms: number): Promise<void> {
    await act(async () => {
      for (const listener of appStateListeners) listener("background");
      now += ms;
      for (const listener of appStateListeners) listener("active");
    });
    await flushEffects();
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => {});
    appStateListeners = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
      const listener = handler as (state: AppStateStatus) => void;
      appStateListeners.push(listener);
      return {
        remove: () => {
          appStateListeners = appStateListeners.filter((l) => l !== listener);
        },
      } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    jest.spyOn(Date, "now").mockImplementation(() => now);
    mockClerkUser = { id: "user_1" };
    mockClerkLoaded = true;
    mockGetToken.mockResolvedValue(TOKEN);
    mockFetchSavedSessions.mockReset();
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: false });
    await AsyncStorage.clear();
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("re-fetches on foreground, republishes the list and re-syncs reminders", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-9-Blue")]);
    const hook = await mountHook();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-9-Blue"]);
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(1);

    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-14-Red")]);
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-9-Blue", data: { kind: "session-reminder", triggerAtMs: 1 } },
    ]);
    mockScheduleNotification.mockClear();
    await resumeAfter(5 * 60_000);

    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(2);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-14-Red"]);
    expect(mockCancelNotification).toHaveBeenCalledWith("Test-Meet-9-Blue");
    expect(mockScheduleNotification.mock.calls.map((call) => call[3])).toContain("Test-Meet-14-Red");
    expect(syncSavedWidget).toHaveBeenCalled();
  });

  it("does not re-fetch on a foreground within a minute of the last load", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-9-Blue")]);
    await mountHook();
    await resumeAfter(10_000);
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(1);
  });

  it("re-fetches on reconnect right after a foreground load that failed offline", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-9-Blue")]);
    const hook = await mountHook();

    mockFetchSavedSessions.mockRejectedValueOnce(new Error("Network request failed"));
    await resumeAfter(5 * 60_000);
    expect(hook.current.syncFailed).toBe(true);
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(2);

    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-14-Red")]);
    now += 10_000;
    await act(async () => {
      dropAndRestoreConnection();
    });
    await flushEffects();
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(3);
    expect(hook.current.syncFailed).toBe(false);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-14-Red"]);
  });

  it("re-fetches after a load that was still failing when the network came back", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-9-Blue")]);
    const hook = await mountHook();

    let fail!: () => void;
    mockFetchSavedSessions.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        fail = () => reject(new Error("Network request failed"));
      }),
    );
    await resumeAfter(5 * 60_000);
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-14-Red")]);
    await act(async () => {
      dropAndRestoreConnection();
    });
    await flushEffects();
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(2);
    await act(async () => fail());
    await flushEffects();

    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(3);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-14-Red"]);
  });

  it("sends queued writes after a load that was still failing when the network came back", async () => {
    mockFetchSavedSessions.mockResolvedValue([]);
    const hook = await mountHook();

    let fail!: () => void;
    mockFetchSavedSessions.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        fail = () => reject(new Error("Network request failed"));
      }),
    );
    await resumeAfter(5 * 60_000);
    mockPutSavedSession.mockRejectedValueOnce(new Error("Network request failed"));
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red"));
    });
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(1);
    await act(async () => {
      dropAndRestoreConnection();
    });
    await flushEffects();
    await act(async () => fail());
    await flushEffects();

    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("re-fetches when the network comes back with nothing queued", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-9-Blue")]);
    const hook = await mountHook();
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-14-Red")]);
    now += 5 * 60_000;
    await act(async () => {
      dropAndRestoreConnection();
    });
    await flushEffects();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-14-Red"]);
  });
});
