import React from "react";
import { NativeModules } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SelectedMeetProvider } from "@/contexts/SelectedMeetContext";
import type { Meet } from "@/data/types/meet";
import { useSavedSessions } from "@/hooks/useSavedSessions";
import { flushEffects } from "@/test-support/async";

let mockUser: { id: string } | null = null;
jest.mock("@clerk/expo", () => {
  const getToken = async () => null;
  return {
    useUser: () => ({ user: mockUser, isLoaded: true }),
    useAuth: () => ({ getToken }),
  };
});
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: false, confirmedEntitlement: null }),
}));
jest.mock("@/hooks/useScheduleData", () => {
  const schedule: unknown[] = [];
  return { useScheduleData: () => ({ schedule, isLoading: false }) };
});
jest.mock("@/hooks/saved-sessions/useReminderSync", () => ({ useReminderSync: () => {} }));
jest.mock("@/lib/networkUtils", () => ({
  onReconnect: () => () => {},
  watchNetworkStatus: () => () => {},
  isNetworkAvailable: async () => true,
}));
jest.mock("@/lib/authCache", () => ({ getCachedAuthState: async () => null }));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/utils/appIntents", () => ({ reindexAppEntities: async () => {} }));
jest.mock("@/data/meets/config", () => ({
  getMeetConfig: async () => ({ time: { timeZoneIdentifier: "America/Denver" } }),
}));

const mockGetCachedMeets = jest.fn<Promise<Meet[]>, []>();
const mockFetchApiMeets = jest.fn<Promise<Meet[]>, []>();
const mockFetchApiMeetByName = jest.fn<Promise<Meet | null>, [string]>();
jest.mock("@/lib/database/meets-list-cache", () => jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetsStorage(() => mockGetCachedMeets()));
jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetsRequests(() => mockFetchApiMeets(), (name) => mockFetchApiMeetByName(name)));
jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => null));
jest.mock("@/lib/database/meet-manager", () => ({
  meetWarmed: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").void,
  fullMeetPrefetched: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").void,
  quickMeetPrefetched: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").void,
}));
jest.mock("@/lib/database/downloaded-meet-expiry", () => ({
  expiredDownloadsCleared: () => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(async () => {}),
}));
jest.mock("@/lib/database/meet-downloads-registry", () =>
  jest.requireActual<typeof import("@/test-support/mocked-meets")>("@/test-support/mocked-meets").mockedMeetDownloads(async () => false),
);
jest.mock("@/lib/database/schedule-resource", () => ({
  primeScheduleCache: () => undefined,
  primeScheduleFetch: () => undefined,
}));
jest.mock("@/lib/database/meet-data-reads", () => ({ getMeetSchedule: async () => [] }));
jest.mock("@/lib/database/sync-manager", () => ({
  SyncManager: class {
    start() {}
    stopSync() {}
  },
}));

const STORED_MEET = "Stored Meet";
const NEVER = new Promise<never>(() => {});

function makeMeet(name: string): Meet {
  return {
    id: name,
    name,
    venue: {
      name: "Venue",
      address: { street: "1 Main", city: "Denver", state: "CO", zip: "80202" },
    },
    time: {
      timeZone: "Mountain",
      timeZoneIdentifier: "America/Denver",
      abbreviation: "MDT",
      utcOffset: -6,
    },
    dates: { start: "2099-06-20", end: "2099-06-22" },
    status: "upcoming",
  };
}

const nativeWrites: string[] = [];
const BLANK = "(no meet): none";
const SESSIONS = `${STORED_MEET}: saved-1`;

function SavedSessionsHost() {
  useSavedSessions();
  return null;
}

let app: ReactTestRenderer | null = null;

async function launch(): Promise<void> {
  await act(async () => {
    app = create(
      <SelectedMeetProvider>
        <SavedSessionsHost />
      </SelectedMeetProvider>,
    );
  });
  await flushEffects();
}

async function closeApp(): Promise<void> {
  await act(async () => app?.unmount());
  app = null;
}

describe("native widget writes per launch", () => {
  const originalModule = NativeModules.SavedWidget;

  beforeEach(async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    nativeWrites.length = 0;
    NativeModules.SavedWidget = {
      updateSavedWidget: (meet: string, sessionsJson: string) => {
        const ids = (JSON.parse(sessionsJson) as { id: string }[]).map(({ id }) => id);
        nativeWrites.push(`${meet || "(no meet)"}: ${ids.join(", ") || "none"}`);
      },
      clearSavedWidget: () => nativeWrites.push("clear"),
    };
    mockUser = { id: "user_1" };
    mockGetCachedMeets.mockReset().mockResolvedValue([makeMeet(STORED_MEET)]);
    mockFetchApiMeets.mockReset().mockResolvedValue([makeMeet(STORED_MEET)]);
    mockFetchApiMeetByName.mockReset().mockResolvedValue(null);
    await AsyncStorage.clear();
    await AsyncStorage.setItem("@selected_meet", STORED_MEET);
    await AsyncStorage.setItem(
      "@saved_sessions_user_1",
      JSON.stringify([
        {
          id: "saved-1",
          meet: STORED_MEET,
          sessionNumber: 1,
          platform: "Red",
          weightClass: "71kg",
          startTime: "10:00 AM",
          weighInTime: "8:00 AM",
          date: "2099-06-20",
        },
      ]),
    );
  });

  afterEach(async () => {
    await closeApp();
    NativeModules.SavedWidget = originalModule;
    jest.restoreAllMocks();
  });

  it("writes the saved sessions once on a warm launch", async () => {
    await launch();

    expect(nativeWrites).toEqual([SESSIONS]);
  });

  it("writes nothing when the app closes before the meet is known", async () => {
    mockGetCachedMeets.mockReturnValue(NEVER);

    await launch();
    await closeApp();

    expect(nativeWrites).toEqual([]);
  });

  it("writes nothing blank while a stored meet missing from the list is looked up", async () => {
    let answerLookup: (meet: Meet) => void = () => {};
    mockGetCachedMeets.mockResolvedValue([makeMeet("Listed Meet")]);
    mockFetchApiMeets.mockResolvedValue([makeMeet("Listed Meet")]);
    mockFetchApiMeetByName.mockReturnValue(
      new Promise((resolve) => {
        answerLookup = resolve;
      }),
    );

    await launch();
    expect(nativeWrites).toEqual([]);
    answerLookup(makeMeet(STORED_MEET));
    await flushEffects();

    expect(nativeWrites).toEqual([SESSIONS]);
  });

  it("clears the widget on a signed-out launch, then writes the meet with no sessions", async () => {
    mockUser = null;

    await launch();

    expect(nativeWrites).toEqual(["clear", `${STORED_MEET}: none`]);
  });

  it("writes the empty state once when there are no meets at all", async () => {
    mockGetCachedMeets.mockResolvedValue([]);
    mockFetchApiMeets.mockResolvedValue([]);
    await AsyncStorage.removeItem("@selected_meet");

    await launch();

    expect(nativeWrites).toEqual([BLANK]);
  });
});
