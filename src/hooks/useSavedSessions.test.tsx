import React from "react";
import { act, create } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, type AppStateStatus } from "react-native";
import { useSavedSessions } from "@/hooks/useSavedSessions";
import { clearLocalUserData } from "@/lib/account-deletion";
import { clearAccountDeleted } from "@/lib/deleted-accounts";
import { fetchSchedule } from "@/lib/database/queries";
import {
  NOTIFICATION_ENABLED_KEY,
  cancelNotification,
  listScheduledNotifications,
  scheduleNotification,
} from "@/utils/notifications";
import { setRemindersEnabled } from "@/lib/reminder-preference";
import { deleteSavedSession, deleteSavedSessions, fetchSavedSessions, putSavedSession } from "@/lib/api/saved-sessions-api";
import { fetchUserPreferences } from "@/lib/api/user-preferences-api";
import { MeetCalApiError } from "@/lib/api/meetcal-api";
import { getMeetData } from "@/lib/database/meet-data-reads";
import { convertToUTC, getMeetConfig } from "@/data/meets/config";
import { clearSavedWidget, syncSavedWidget } from "@/utils/savedWidget";
import { reindexAppEntities } from "@/utils/appIntents";
import {
  countPendingWrites,
  flushOutbox,
  markSessionPut,
  MAX_SAVED_SESSION_ATHLETE_NAMES,
  readOutbox,
} from "@/lib/saved-sessions-outbox";
import { MAX_RECONCILE_FETCHES } from "@/lib/saved-sessions-load";
import type { LiftResult } from "@/data/types/athletes";
import type { Schedule } from "@/types/schedule";
import { itemAt } from "@/test-support/checked-access";

let mockClerkUser: { id: string } | null = null;
let mockClerkLoaded = false;
const mockGetToken = jest.fn<Promise<string | null>, []>(async () => null);

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub })}.sig`;
}
const TOKEN = jwtFor("user_1");
const WRITE_REVISION = { device: expect.any(String), rev: expect.any(Number) };

jest.mock("@clerk/expo", () => ({
  useUser: () => ({ user: mockClerkUser, isLoaded: mockClerkLoaded }),
  useAuth: () => ({ getToken: mockGetToken }),
}));

const mockNetworkListeners = new Set<(isConnected: boolean) => void>();
const mockNetworkListener = (isConnected: boolean) => {
  for (const listener of [...mockNetworkListeners]) listener(isConnected);
};
let mockIsNetworkAvailable = true;
jest.mock("@/lib/networkUtils", () => ({
  subscribeToNetworkChanges: (callback: (isConnected: boolean) => void) => {
    mockNetworkListeners.add(callback);
    return () => {
      mockNetworkListeners.delete(callback);
    };
  },
  isNetworkAvailable: async () => mockIsNetworkAvailable,
}));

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

jest.mock("@/lib/data/mutable-resource", () => ({
  reconnectRefetchDelayMs: () => 0,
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

jest.mock("@/lib/database/queries", () => ({
  fetchSchedule: jest.fn(),
}));

jest.mock("@/lib/database/meet-data-reads", () => ({
  getMeetData: jest.fn(async () => ({ schedule: null })),
  getMeetSchedule: jest.fn(async () => []),
}));

jest.mock("@/lib/authCache", () => ({
  getCachedAuthState: jest.fn(async () => ({
    isSignedIn: true,
    userId: "user_1",
  })),
}));

jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));

jest.mock("@/utils/savedWidget", () => ({
  syncSavedWidget: jest.fn(),
  clearSavedWidget: jest.fn(),
}));

jest.mock("@/utils/appIntents", () => ({ reindexAppEntities: jest.fn() }));

jest.mock("@/utils/notifications", () => ({
  NOTIFICATION_ENABLED_KEY: "notificationsEnabled",
  scheduleNotification: jest.fn(async () => "notification-id"),
  cancelNotification: jest.fn(async () => undefined),
  listScheduledNotifications: jest.fn(async () => []),
}));

jest.mock("@/data/meets/config", () => ({
  getMeetConfig: jest.fn(async () => ({
    time: { timeZoneIdentifier: "America/New_York" },
  })),
  convertToUTC: jest.fn(() => new Date("2099-01-01T15:00:00.000Z")),
}));

jest.mock("@/lib/api/meetcal-api", () => {
  class MeetCalApiError extends Error {
    status: number;
    body: string;
    constructor(message: string, status: number, body: string) {
      super(message);
      this.name = "MeetCalApiError";
      this.status = status;
      this.body = body;
    }
  }
  class MeetCalApiTimeoutError extends Error {}
  return { MeetCalApiError, MeetCalApiTimeoutError };
});
jest.mock("@/lib/api/saved-sessions-api", () => ({
  deleteSavedSession: jest.fn(async () => ({ deleted: true })),
  deleteSavedSessions: jest.fn(async () => ({ deleted_count: 0 })),
  fetchSavedSessions: jest.fn(async () => []),
  putSavedSession: jest.fn(async (_token: string, id: string) => ({
    session_id: id,
    updated_at: 1,
  })),
}));
jest.mock("@/lib/api/user-preferences-api", () => ({
  fetchUserPreferences: jest.fn(async () => ({
    auto_unsave_started_sessions: false,
  })),
}));
jest.mock("@/lib/api/server-clock", () => ({
  refreshServerClock: async () => ({ skewMs: 0, sampledAt: Date.now() }),
  getServerClockSample: () => null,
  MAX_PLAUSIBLE_CLOCK_SKEW_MS: 15 * 60 * 1000,
}));

const mockFetchSavedSessions = fetchSavedSessions as jest.MockedFunction<
  typeof fetchSavedSessions
>;
const mockFetchUserPreferences = fetchUserPreferences as jest.MockedFunction<
  typeof fetchUserPreferences
>;
const mockPutSavedSession = putSavedSession as jest.MockedFunction<
  typeof putSavedSession
>;
const mockDeleteSavedSession = deleteSavedSession as jest.MockedFunction<
  typeof deleteSavedSession
>;
const mockDeleteSavedSessions = deleteSavedSessions as jest.MockedFunction<
  typeof deleteSavedSessions
>;
const mockGetMeetData = getMeetData as jest.MockedFunction<typeof getMeetData>;
const mockConvertToUTC = convertToUTC as jest.MockedFunction<typeof convertToUTC>;

beforeEach(() => {
  mockConvertToUTC.mockReturnValue(new Date("2099-01-01T15:00:00.000Z"));
  mockClerkLoaded = false;
  mockIsNetworkAvailable = true;
  mockIsSubscribed = true;
  mockConfirmedIsSubscribed = true;
  mockConfirmedFor = "user_1";
  mockSelectedMeetSchedule = [];
  mockListScheduled.mockResolvedValue([]);
});

const mockListScheduled = listScheduledNotifications as jest.MockedFunction<
  typeof listScheduledNotifications
>;

const mockFetchSchedule = fetchSchedule as jest.MockedFunction<
  typeof fetchSchedule
>;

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

type Hook = ReturnType<typeof useSavedSessions>;

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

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
    ref.current = useSavedSessions();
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
    await flush();
  };
  await flush();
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

describe("saveAllFromAthletes", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
    await AsyncStorage.setItem(NOTIFICATION_ENABLED_KEY, "true");
    mockFetchSchedule.mockResolvedValue(SCHEDULE);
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

    expect(mockFetchSchedule).toHaveBeenCalledTimes(1);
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

    expect(mockFetchSchedule).not.toHaveBeenCalled();
    expect(hook.current.savedSessions).toHaveLength(3);
  });

  it("does not fetch the schedule for a single save", async () => {
    const hook = await mountHook();

    await act(async () => {
      await hook.current.saveSession(makeSession("Test Meet-1-Red"));
    });

    expect(mockFetchSchedule).not.toHaveBeenCalled();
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
    await flush();

    expect(scheduleNotification).toHaveBeenCalledTimes(3);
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
      mockFetchSchedule.mockImplementationOnce(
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
      await flush();
      expect(mockFetchSchedule).toHaveBeenCalledTimes(1);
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

  it.each(["{", "null", '{}', '"sessions"'])("ignores malformed cache %s", async (raw) => {
    await AsyncStorage.setItem("@saved_sessions_user_1", raw);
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
    mockConvertToUTC.mockReturnValue(new Date("2099-01-01T15:00:00.000Z"));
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

    expect(mockFetchSavedSessions.mock.calls.length - fetchesBefore).toBe(2);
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
    expect(scheduleNotification).not.toHaveBeenCalled();
    expect(hook.current.savedSessions).toEqual([]);
    expect(hook.current.isSessionSaved("Test-Meet-1-Red")).toBe(false);
  });

  it("restores the previous version when the server refuses an edit", async () => {
    const hook = await mountHook();
    await act(async () => {
      await hook.current.saveSession(makeSession("Test-Meet-1-Red", { notes: "kept" }));
    });
    mockPutSavedSession.mockRejectedValueOnce(new MeetCalApiError("notes too long", 400, ""));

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
    mockFetchSavedSessions.mockResolvedValue([]);

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(mockPutSavedSession).toHaveBeenCalledWith(TOKEN, "Test-Meet-1-Red", expect.anything(), WRITE_REVISION);
    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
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
    await flush();

    expect(hook.current.savedSessions).toEqual([]);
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
      mockNetworkListener?.(true);
    });
    await flush();
    expect(mockPutSavedSession).not.toHaveBeenCalled();

    await act(async () => {
      mockNetworkListener?.(false);
      mockNetworkListener?.(true);
    });
    await flush();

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
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConvertToUTC.mockReturnValue(new Date("2000-01-01T15:00:00.000Z"));

    const hook = await mountHook();

    expect(hook.current.savedSessions).toEqual([]);
    expect(cancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
  });

  it("prunes only once RevenueCat confirms the subscription, not on the cached hint", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConvertToUTC.mockReturnValue(new Date("2000-01-01T15:00:00.000Z"));
    mockConfirmedIsSubscribed = null;

    const hook = await mountHook();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(deleteSavedSession).not.toHaveBeenCalled();

    mockConfirmedIsSubscribed = true;
    await hook.rerender();

    expect(hook.current.savedSessions).toEqual([]);
  });

  it("never prunes on the previous account's confirmed subscription after a switch", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConvertToUTC.mockReturnValue(new Date("2000-01-01T15:00:00.000Z"));
    mockConfirmedFor = "user_0";

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(deleteSavedSession).not.toHaveBeenCalled();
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
    await flush();

    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(2);
  });

  it("never prunes for a lapse RevenueCat reports, though the cache says subscribed", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConvertToUTC.mockReturnValue(new Date("2000-01-01T15:00:00.000Z"));
    mockConfirmedIsSubscribed = false;

    const hook = await mountHook();

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect(deleteSavedSession).not.toHaveBeenCalled();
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

  it("does not prune with a token issued for a different user", async () => {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify([makeSession("Test-Meet-1-Red")]));
    mockFetchUserPreferences.mockResolvedValue({ auto_unsave_started_sessions: true });
    mockConvertToUTC.mockReturnValue(new Date("2000-01-01T15:00:00.000Z"));
    mockGetToken.mockResolvedValue(jwtFor("user_2"));

    const hook = await mountHook();

    expect(mockFetchUserPreferences).not.toHaveBeenCalled();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    expect((await readOutbox("user_1")).sessions["Test-Meet-1-Red"]?.op).not.toBe("delete");
    expect(mockPutSavedSession).not.toHaveBeenCalled();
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

  it("folds legacy rows into the list once, then drops the legacy key", async () => {
    await AsyncStorage.setItem(
      "savedSessions_user_1",
      JSON.stringify([{ ...makeSession("old"), meet: undefined }]),
    );
    const hook = await mountHook();

    await act(async () => {
      await hook.current.migrateLegacySessions("Test Meet" as never);
    });

    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-1-Red"]);
    await expect(AsyncStorage.getItem("savedSessions_user_1")).resolves.toBeNull();
    expect(mockPutSavedSession).toHaveBeenCalledTimes(1);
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
    mockFetchSchedule.mockReset();
    mockGetMeetData.mockReset();
    mockGetMeetData.mockResolvedValue({ schedule: null } as never);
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

  it("resets one meet: only that meet's rows go, locally, on the server and in legacy storage", async () => {
    const hook = await mountWithTwoMeets();
    await AsyncStorage.setItem(
      "savedSessions_user_1",
      JSON.stringify([makeSession("legacy-a"), { ...makeSession("legacy-b"), meet: OTHER_MEET }]),
    );

    let ok = false;
    await act(async () => {
      ok = await hook.current.resetAllSessions("Test Meet" as never);
    });

    expect(ok).toBe(true);
    expect(mockDeleteSavedSessions).toHaveBeenCalledWith(TOKEN, "Test Meet", WRITE_REVISION);
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Other-Meet-1-Red"]);
    const stored = JSON.parse((await AsyncStorage.getItem(SESSION_KEY)) ?? "[]");
    expect(stored.map((s: { id: string }) => s.id)).toEqual(["Other-Meet-1-Red"]);
    const legacy = JSON.parse((await AsyncStorage.getItem("savedSessions_user_1")) ?? "[]");
    expect(legacy.map((s: { id: string }) => s.id)).toEqual(["legacy-b"]);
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
    mockFetchSchedule.mockRejectedValue(new Error("offline"));
    mockGetMeetData.mockResolvedValue({ schedule: SCHEDULE } as never);
    const hook = await mountHook();

    let ok = false;
    await act(async () => {
      ok = (await hook.current.saveAllFromAthletes(ATHLETES, "Test Meet" as never)).saved === 3;
    });

    expect(ok).toBe(true);
    expect(mockGetMeetData).toHaveBeenCalledWith("Test Meet");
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

  it("keeps the cached user while offline, then drops them when the network returns", async () => {
    mockIsNetworkAvailable = false;
    mockClerkLoaded = true;
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);

    mockIsNetworkAvailable = true;
    await act(async () => {
      mockNetworkListener(false);
      mockNetworkListener(true);
    });
    await flush();

    expect(hook.current.savedSessions).toEqual([]);
  });

  it("blanks a deleted account's sessions and widget at once, even offline with the cached user active (#250)", async () => {
    mockIsNetworkAvailable = false;
    mockClerkLoaded = true;
    const hook = await mountHook();
    expect(hook.current.savedSessions).toHaveLength(1);
    (clearSavedWidget as jest.Mock).mockClear();

    await act(async () => {
      await clearLocalUserData("user_1");
    });
    await flush();

    expect(hook.current.savedSessions).toEqual([]);
    expect(clearSavedWidget).toHaveBeenCalled();
    expect(await AsyncStorage.getItem(SESSION_KEY)).toBeNull();
    clearAccountDeleted("user_1");
  });
});

describe("session reminders follow the saved list", () => {
  const mockScheduleNotification = scheduleNotification as jest.MockedFunction<
    typeof scheduleNotification
  >;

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
      await setRemindersEnabled(true);
    });
    await flush();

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
    expect(cancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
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
      expect(cancelNotification).not.toHaveBeenCalled();
      expect(hook.current).toMatchObject({ userId: null, isLoading: false, isUserConfirmed: false });

      mockClerkLoaded = true;
      await hook.rerender();
      expect(hook.current.isUserConfirmed).toBe(true);
      expect(cancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
    } finally {
      getCachedAuthState.mockResolvedValue({ isSignedIn: true, userId: "user_1" });
    }
  });

  it("cancels the reminders of a reset", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-1-Red")]);
    const hook = await mountHook();
    mockListScheduled.mockResolvedValue([
      { identifier: "Test-Meet-1-Red", data: { kind: "session-reminder", triggerAtMs: 1 } },
    ]);

    await act(async () => {
      await hook.current.resetAllSessions();
    });
    await flush();

    expect(cancelNotification).toHaveBeenCalledWith("Test-Meet-1-Red");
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
  const mockGetMeetConfig = getMeetConfig as jest.MockedFunction<typeof getMeetConfig>;
  const mockSyncSavedWidget = syncSavedWidget as jest.MockedFunction<typeof syncSavedWidget>;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockClerkUser = null;
    mockGetToken.mockResolvedValue(null);
    await AsyncStorage.clear();
  });

  afterEach(() => {
    mockSelectedMeet = null;
    mockGetMeetConfig.mockImplementation((async () => ({
      time: { timeZoneIdentifier: "America/New_York" },
    })) as never);
  });

  it("does not let a slow config lookup for the previous meet repaint the widget", async () => {
    let resolveMeetA: (value: unknown) => void = () => {};
    mockGetMeetConfig.mockImplementation(((meet: string) =>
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
    await flush();

    expect(mockSyncSavedWidget.mock.calls.some(([meet]) => meet === "Meet A")).toBe(false);
    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet B", expect.any(Array), "America/Denver");
  });

  it("still updates the widget with no zone when the meet config cannot be read", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockGetMeetConfig.mockRejectedValue(new Error("Meet not found"));
    mockSelectedMeet = "Meet C";
    await mountHook();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet C", expect.any(Array), null);
    expect(reindexAppEntities).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("keeps the meet's last known zone when a later config lookup fails", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockGetMeetConfig.mockResolvedValue({ time: { timeZoneIdentifier: "America/Denver" } } as never);
    mockSelectedMeet = "Meet F";
    const hook = await mountHook();
    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet F", expect.any(Array), "America/Denver");

    mockSelectedMeet = "Meet G";
    await hook.rerender();
    mockGetMeetConfig.mockRejectedValue(new Error("offline"));
    mockSelectedMeet = "Meet F";
    await hook.rerender();
    await flush();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet F", expect.any(Array), "America/Denver");
    warnSpy.mockRestore();
  });

  it("passes no zone when the meet config has none", async () => {
    mockGetMeetConfig.mockResolvedValue({ time: { timeZoneIdentifier: "" } } as never);
    mockSelectedMeet = "Meet D";
    await mountHook();

    expect(mockSyncSavedWidget).toHaveBeenLastCalledWith("Meet D", expect.any(Array), null);
  });

  it("passes no zone for a meet whose zone is unknown, not the Eastern fallback", async () => {
    mockGetMeetConfig.mockResolvedValue({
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
      await flush();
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
    await flush();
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
    await flush();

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
      await clearLocalUserData("user_1");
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
  const mockScheduleNotification = scheduleNotification as jest.MockedFunction<
    typeof scheduleNotification
  >;
  let appStateListeners: ((state: AppStateStatus) => void)[] = [];
  let now = Date.UTC(2026, 9, 12, 12);

  async function resumeAfter(ms: number): Promise<void> {
    await act(async () => {
      for (const listener of appStateListeners) listener("background");
      now += ms;
      for (const listener of appStateListeners) listener("active");
    });
    await flush();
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
    expect(cancelNotification).toHaveBeenCalledWith("Test-Meet-9-Blue");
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
      mockNetworkListener(false);
      mockNetworkListener(true);
    });
    await flush();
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
      mockNetworkListener(false);
      mockNetworkListener(true);
    });
    await flush();
    expect(mockFetchSavedSessions).toHaveBeenCalledTimes(2);
    await act(async () => fail());
    await flush();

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
      mockNetworkListener(false);
      mockNetworkListener(true);
    });
    await flush();
    await act(async () => fail());
    await flush();

    expect(countPendingWrites(await readOutbox("user_1"))).toBe(0);
  });

  it("re-fetches when the network comes back with nothing queued", async () => {
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-9-Blue")]);
    const hook = await mountHook();
    mockFetchSavedSessions.mockResolvedValue([apiRow("Test-Meet-14-Red")]);
    now += 5 * 60_000;
    await act(async () => {
      mockNetworkListener(false);
      mockNetworkListener(true);
    });
    await flush();
    expect(hook.current.savedSessions.map((s) => s.id)).toEqual(["Test-Meet-14-Red"]);
  });
});
