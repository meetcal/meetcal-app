import AsyncStorage from "@react-native-async-storage/async-storage";
import type { LiftResult } from "@/data/types/athletes";
import * as Effect from "effect/Effect";
import { describeSaveSessionsFailure, type SavedSessionsActionDeps } from "@/lib/saved-sessions-actions";
import { createSerialQueue } from "@/lib/saved-sessions-queue";
import { countPendingWrites, mergeServerSessions } from "@/lib/saved-sessions-outbox";
import { readOutbox } from "@/test-support/promised-outbox";
import { removeSession, resetAllSessions, saveAllFromAthletes, saveSession } from "@/test-support/promised-saved-sessions";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { hasEditSince } from "@/lib/session-edit-times";
import { readSessionEditTimes, recordSessionEdits } from "@/test-support/promised";
import type { Schedule } from "@/types/schedule";

jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/lib/database/schedule-resource", () => ({ scheduleResource: {} }));

jest.mock("@/utils/watchBridge", () => ({ hasWatchBridge: () => true }));

describe("describeSaveSessionsFailure", () => {
  it("is null when every session was saved", () => {
    expect(describeSaveSessionsFailure({ total: 3, saved: 3 })).toBeNull();
  });

  it("says Saved N of M for a partial save", () => {
    expect(describeSaveSessionsFailure({ total: 12, saved: 11 })).toBe(
      "Saved 11 of 12 sessions. The rest could not be saved.",
    );
  });

  it("reports a total failure and an empty batch", () => {
    expect(describeSaveSessionsFailure({ total: 3, saved: 0 })).toBe("Failed to save sessions.");
    expect(describeSaveSessionsFailure({ total: 0, saved: 0 })).toBe(
      "There are no sessions to save.",
    );
  });
});

describe("when a session was last edited", () => {
  const USER = "user_1";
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
  const schedule: Schedule = [
    {
      date: "June 20, 2026",
      fullDate: "2026-06-20",
      sessions: [
        {
          id: "3",
          number: 3,
          startTime: "9:00 AM",
          weighInTime: "7:00 AM",
          platforms: [
            { platform: "Red", weightClass: "89", platformStartTime: "9:00 AM", platformWeighInTime: "7:00 AM" },
          ],
        },
      ],
    },
  ];
  let stored: SavedSession[] = [];
  const deps: SavedSessionsActionDeps = {
    userId: USER,
    queue: createSerialQueue(),
    isActive: (id) => id === USER,
    publishPending: (next) => { stored = next; },
    readStoredSessions: () => Effect.sync(() => stored),
    commitSessions: (next) => Effect.sync(() => { stored = next; }),
    syncOutbox: () => Effect.succeed(null),
    unconfirmedEdits: new Map(),
    reloadWithoutPruning: () => {},
  };

  beforeEach(async () => {
    stored = [];
    await AsyncStorage.clear();
  });

  const editTimes = async () => (await readSessionEditTimes(USER)).sessions;

  it.each(["save", "remove", "reset", "reset all"])("never hides a %s after the list write fails", async (action) => {
    stored = action === "save" ? [] : [session];
    const before = stored;
    const failed = { ...deps, commitSessions: () => Effect.fail(new Error("disk full")) };
    const accepted = action === "save" ? await saveSession(failed, session)
      : action === "remove" ? await removeSession(failed, session.id)
      : await resetAllSessions(failed, action === "reset" ? MEET : undefined);
    const pending = await readOutbox(USER);
    expect(mergeServerSessions(before, pending)).toEqual(stored);
    expect(countPendingWrites(pending)).toBe(accepted ? 1 : 0);
    expect(stored).toEqual(accepted ? (action === "save" ? [session] : []) : before);
  });

  it("is the time of a save or a removal, or the time the watch gave it", async () => {
    const before = Date.now();
    await saveSession(deps, session);
    expect((await editTimes())[session.id]).toBeGreaterThanOrEqual(before);

    await AsyncStorage.clear();
    await saveSession(deps, session, { editedAtMs: 100 });
    expect(await editTimes()).toEqual({ [session.id]: 100 });
    await removeSession(deps, session.id, { editedAtMs: 200 });
    expect(await editTimes()).toEqual({ [session.id]: 200 });
    expect(stored).toEqual([]);

    await saveSession(deps, session);
    await removeSession(deps, session.id);
    expect((await editTimes())[session.id]).toBeGreaterThanOrEqual(before);
  });

  it("keeps a session removed that this phone does not hold when an older save of it arrives", async () => {
    await expect(removeSession(deps, session.id, { editedAtMs: 200 })).resolves.toBe(true);
    expect(await editTimes()).toEqual({ [session.id]: 200 });
    await expect(saveSession(deps, session, { editedAtMs: 100 })).resolves.toBe(false);
    expect(stored).toEqual([]);
  });

  it("is recorded for every session saved with a list of athletes, and for a reset", async () => {
    const before = Date.now();
    const athlete = { name: "A", session: { number: 3, platform: "Red" } } as unknown as LiftResult;
    await expect(saveAllFromAthletes(deps, [athlete], MEET, schedule)).resolves.toEqual({ total: 1, saved: 1 });
    expect(Object.values(await editTimes())).toEqual([expect.any(Number)]);

    await resetAllSessions(deps, MEET);
    expect(hasEditSince(await readSessionEditTimes(USER), "another", MEET, before)).toBe(true);
  });

  it("keeps an older watch change from replacing a later edit", async () => {
    stored = [session];
    await recordSessionEdits(USER, [session.id], 300);
    await expect(removeSession(deps, session.id, { editedAtMs: 200 })).resolves.toBe(false);
    expect(stored).toEqual([session]);

    stored = [];
    await expect(saveSession(deps, session, { editedAtMs: 200 })).resolves.toBe(false);
    expect(stored).toEqual([]);
    expect(await editTimes()).toEqual({ [session.id]: 300 });
  });
});
