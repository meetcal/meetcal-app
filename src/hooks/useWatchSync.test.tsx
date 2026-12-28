import AsyncStorage from "@react-native-async-storage/async-storage";
import type * as Effect from "effect/Effect";
import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { useWatchSync, WATCH_SNAPSHOT_DEBOUNCE_MS } from "@/hooks/useWatchSync";
import { attempting } from "@/lib/effects";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { deferred } from "@/test-support/async";
import { recordSessionEdits } from "@/test-support/promised";
import type { WatchChange, WatchSnapshot } from "@/utils/watchContract";

const MEET = "2026 Test Open";
const session: SavedSession = {
  id: "2026-Test-Open-3-Red",
  meet: MEET,
  sessionNumber: 3,
  platform: "Red",
  weightClass: "89",
  startTime: "9:00 AM",
  weighInTime: "7:00 AM",
  date: "2026-06-20",
};
const removal: WatchChange = {
  id: "c1",
  user_id: "user_1",
  op: "remove",
  meet: MEET,
  session_number: 3,
  platform: "Red",
  changed_at_ms: 1_000,
};

const mockRemoveSession = jest.fn(async (..._asked: [string, { editedAtMs: number }]) => true);
const saved = {
  userId: "user_1" as string | null,
  isUserConfirmed: true,
  savedSessions: [session],
  isLoading: false,
  sessionSaved: jest.fn(),
  sessionRemoved: (...asked: Parameters<typeof mockRemoveSession>) => attempting(() => mockRemoveSession(...asked)),
};
const meet = {
  selectedMeet: MEET as string | null,
  meetDetails: {
    name: MEET,
    time: { timeZone: "America/Denver", timeZoneIdentifier: "America/Denver" },
  } as { name: string } | null,
  isLoading: false,
  isResolvingStoredMeet: false,
};
let mockSaved = saved;
let mockMeet = meet;
jest.mock("@/contexts/SavedSessionsContext", () => ({ useSavedSessions: () => mockSaved }));
jest.mock("@/contexts/SelectedMeetContext", () => ({ useSelectedMeet: () => mockMeet }));
jest.mock("@/lib/database/latest-schedule", () => ({
  latestSchedule: () => jest.requireActual<typeof Effect>("effect/Effect").succeed({ schedule: [], isCurrent: true }),
}));

let mockHasBridge = true;
let mockReceived: WatchChange[] = [];
const mockRead = jest.fn(async () => JSON.stringify(mockReceived));
let mockAnnounce: () => void = () => {};
const mockSend = jest.fn<void, [WatchSnapshot]>();
jest.mock("@/utils/watchBridge", () => ({
  hasWatchBridge: () => mockHasBridge,
  receivedWatchChanges: jest
    .requireActual<typeof Effect>("effect/Effect")
    .promise(() => mockRead()),
  sendWatchSnapshot: (snapshot: WatchSnapshot) => mockSend(snapshot),
  subscribeToWatchChanges: (listener: () => void) => {
    mockAnnounce = listener;
    return () => {};
  },
}));

function Harness() {
  useWatchSync();
  return null;
}

let renderer: ReactTestRenderer | null = null;

async function settle() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(WATCH_SNAPSHOT_DEBOUNCE_MS);
  });
}

async function render() {
  await act(async () => {
    if (renderer) renderer.update(<Harness />);
    else renderer = create(<Harness />);
  });
  await settle();
}

describe("useWatchSync", () => {
  let changeAppState: (state: AppStateStatus) => void = () => {};

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockSaved = saved;
    mockMeet = meet;
    mockHasBridge = true;
    mockReceived = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
      changeAppState = handler as (state: AppStateStatus) => void;
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(async () => {
    await act(async () => renderer?.unmount());
    renderer = null;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("sends the selected meet's saved sessions once, however often it renders", async () => {
    await render();
    mockSaved = { ...saved, savedSessions: [{ ...session }] };
    await render();
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0]?.[0]).toMatchObject({
      user_id: "user_1",
      selected_meet: MEET,
      time_zone: "America/Denver",
      saved_sessions: [{ session_number: session.sessionNumber, platform: session.platform }],
      handled_changes: [],
    });
  });

  it("leaves a session alone that was edited on the phone after the watch removed it", async () => {
    await recordSessionEdits("user_1", [session.id], removal.changed_at_ms + 1);
    mockReceived = [removal];
    await render();
    expect(mockRemoveSession).not.toHaveBeenCalled();
    await AsyncStorage.clear();
  });

  it("sends nothing until the sessions and the meet have loaded", async () => {
    mockSaved = { ...saved, isLoading: true };
    await render();
    mockSaved = saved;
    mockMeet = { ...meet, isLoading: true };
    await render();
    mockMeet = { ...meet, meetDetails: null };
    await render();
    expect(mockSend).not.toHaveBeenCalled();
    mockMeet = meet;
    await render();
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("does not tell the watch there is no meet while the stored one is being looked up", async () => {
    mockMeet = { ...meet, selectedMeet: null, meetDetails: null, isResolvingStoredMeet: true };
    await render();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("keeps the watch's changes and sessions until it knows who is signed in", async () => {
    mockReceived = [removal];
    mockSaved = { ...saved, userId: null, isUserConfirmed: false, savedSessions: [] };
    await render();
    expect(mockSend).not.toHaveBeenCalled();
    mockSaved = saved;
    await render();
    expect(mockRemoveSession).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.lastCall?.[0]).toMatchObject({ user_id: "user_1", handled_changes: ["c1"] });
  });

  it("clears the watch after signing out", async () => {
    await render();
    mockSaved = { ...saved, userId: null, savedSessions: [] };
    await render();
    expect(mockSend.mock.lastCall?.[0]).toMatchObject({ user_id: null, saved_sessions: [] });
  });

  it.each([true, false])("clears a confirmed sign-out while meet details are missing, with a previous owner %s", async (knownOwner) => {
    if (knownOwner) await render();
    mockMeet = { ...meet, meetDetails: null, isLoading: true };
    mockSaved = { ...saved, userId: null, isUserConfirmed: false, savedSessions: [] };
    mockSend.mockClear();
    await render();
    expect(mockSend).not.toHaveBeenCalled();
    mockSaved = { ...mockSaved, isUserConfirmed: true };
    await act(async () => renderer?.update(<Harness />));
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.lastCall?.[0]).toMatchObject({ user_id: null, selected_meet: null, saved_sessions: [] });
  });

  it.each([false, true])("clears the previous owner's snapshot when the next account cannot load (intervening unknown %s)", async (unknown) => {
    await render();
    if (unknown) {
      mockSaved = { ...saved, userId: null, isUserConfirmed: false, savedSessions: [] };
      mockSend.mockClear();
      await render();
      expect(mockSend).not.toHaveBeenCalled();
    }
    mockSaved = { ...saved, userId: "user_2", isUserConfirmed: false, savedSessions: [] };
    await render();
    expect(mockSend.mock.lastCall?.[0]).toMatchObject({ user_id: "user_2", saved_sessions: [], handled_changes: [] });
    mockSaved = { ...saved, userId: "user_2", savedSessions: [{ ...session, startTime: "11:00 AM" }] };
    await render();
    expect(mockSend.mock.lastCall?.[0]).toMatchObject({ user_id: "user_2", saved_sessions: [{ start_time: "11:00 AM" }] });
  });

  it("applies a change the watch announces and tells the watch it was handled", async () => {
    await render();
    mockReceived = [removal];
    await act(async () => mockAnnounce());
    await settle();
    expect(mockRemoveSession).toHaveBeenCalledWith(session.id, { editedAtMs: 1_000 });
    expect(mockSend.mock.lastCall?.[0].handled_changes).toEqual(["c1"]);
  });

  it("applies a change that arrived before launch, and one found on returning to the app", async () => {
    mockReceived = [removal];
    await render();
    expect(mockRemoveSession).toHaveBeenCalledTimes(1);
    mockReceived = [{ ...removal, id: "c2", changed_at_ms: 2_000 }];
    await act(async () => changeAppState("active"));
    await settle();
    expect(mockRemoveSession).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.lastCall?.[0].handled_changes).toEqual(["c2"]);
  });

  it("reports changes it could not read and reads them again on returning to the app", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    const refusal = new Error("unreadable");
    mockRead.mockRejectedValueOnce(refusal);
    mockReceived = [removal];
    await render();
    expect(warned).toHaveBeenCalledWith("[Watch] Could not read changes from the watch", refusal);
    expect(mockRemoveSession).not.toHaveBeenCalled();
    await act(async () => changeAppState("active"));
    await settle();
    expect(mockRemoveSession).toHaveBeenCalledTimes(1);
  });

  it("applies one batch of changes before it reads the next, with the sessions saved by then", async () => {
    await render();
    mockReceived = [removal];
    const removing = deferred<boolean>();
    mockRemoveSession.mockReturnValueOnce(removing.promise);
    await act(async () => mockAnnounce());
    await settle();
    mockRead.mockClear();
    mockReceived = [{ ...removal, id: "c2", changed_at_ms: 2_000 }];
    await act(async () => mockAnnounce());
    await settle();
    expect(mockRead).not.toHaveBeenCalled();

    mockSaved = { ...saved, savedSessions: [{ ...session, id: "stored-later" }] };
    await render();
    await act(async () => removing.resolve(true));
    await settle();
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(mockRemoveSession).toHaveBeenLastCalledWith("stored-later", { editedAtMs: 2_000 });
  });

  it("does nothing without a watch bridge", async () => {
    mockHasBridge = false;
    mockReceived = [removal];
    await render();
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRemoveSession).not.toHaveBeenCalled();
  });
});
