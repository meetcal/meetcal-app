import { attempting } from "@/lib/effects";
import { promised } from "@/test-support/promising";
import type { SavedSession } from "@/lib/saved-sessions-store";
import type { SessionEditTimes } from "@/lib/session-edit-times";
import { parseWatchChanges, watchChangeApplied, watchChangesApplied, type WatchChangeDeps } from "@/lib/watch-changes";
import type { LatestSchedule } from "@/lib/database/latest-schedule";
import type { Schedule } from "@/types/schedule";
import type { WatchChange } from "@/utils/watchContract";

const MEET = "2026 Test Open";

const SCHEDULE: Schedule = [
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

const change: WatchChange = {
  id: "c1",
  user_id: "user_1",
  op: "save",
  meet: MEET,
  session_number: 3,
  platform: "Red",
  changed_at_ms: 1_000,
};

const saved: SavedSession = {
  id: "2026-Test-Open-3-Red",
  meet: MEET,
  sessionNumber: 3,
  platform: "Red",
  weightClass: "89",
  startTime: "9:00 AM",
  weighInTime: "7:00 AM",
  date: "2026-06-20",
};

const CURRENT: LatestSchedule = { schedule: SCHEDULE, isCurrent: true };
const NO_EDITS: SessionEditTimes = { sessions: {}, resets: {} };

type PromisedActions = {
  readEditTimes: (userId: string) => Promise<SessionEditTimes>;
  readSchedule: (meet: string) => Promise<LatestSchedule>;
  saveSession: (session: SavedSession, options: { editedAtMs: number }) => Promise<boolean>;
  removeSession: (sessionId: string, options: { editedAtMs: number }) => Promise<boolean>;
};
type PromisedDeps = Omit<WatchChangeDeps, keyof PromisedActions> & PromisedActions;

const effectful = (deps: PromisedDeps): WatchChangeDeps => ({
  ...deps,
  readEditTimes: (userId) => attempting(() => deps.readEditTimes(userId)),
  readSchedule: (meet) => attempting(() => deps.readSchedule(meet)),
  saveSession: (session, options) => attempting(() => deps.saveSession(session, options)),
  removeSession: (sessionId, options) => attempting(() => deps.removeSession(sessionId, options)),
});

const applyWatchChange = (change: WatchChange, deps: PromisedDeps) => promised(watchChangeApplied(change, effectful(deps)));
const applyWatchChanges = (changes: readonly WatchChange[], deps: PromisedDeps) =>
  promised(watchChangesApplied(changes, effectful(deps)));

function deps(overrides: Partial<PromisedDeps> = {}) {
  return {
    userId: "user_1",
    savedSessions: [],
    readEditTimes: jest.fn(async () => NO_EDITS),
    readSchedule: jest.fn(async () => CURRENT),
    saveSession: jest.fn(async () => true),
    removeSession: jest.fn(async () => true),
    ...overrides,
  };
}

describe("parseWatchChanges", () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("reads nothing when the watch has sent nothing", () => {
    expect(parseWatchChanges(null)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("ignores text that is not a list of changes", () => {
    expect(parseWatchChanges("not json")).toEqual([]);
    expect(parseWatchChanges("{}")).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("drops a malformed change and keeps the rest, oldest first", () => {
    const later = { ...change, id: "c2", changed_at_ms: 2_000 };
    const received = [later, { ...change, op: "rename" }, { ...change, session_number: "3" }, null, change];
    expect(parseWatchChanges(JSON.stringify(received)).map(({ id }) => id)).toEqual(["c1", "c2"]);
  });
});

describe("watchChangeApplied", () => {
  it("saves the session with the times in the schedule, at the time it was changed", async () => {
    const d = deps();
    await expect(applyWatchChange(change, d)).resolves.toBe("handled");
    expect(d.saveSession).toHaveBeenCalledWith(saved, { editedAtMs: 1_000 });
  });

  it("removes the stored session, whatever case its platform is written in", async () => {
    const d = deps({ savedSessions: [{ ...saved, id: "stored-id" }] });
    await expect(applyWatchChange({ ...change, op: "remove", platform: "RED" }, d)).resolves.toBe("handled");
    expect(d.removeSession).toHaveBeenCalledWith("stored-id", { editedAtMs: 1_000 });
  });

  it("drops a change made under another account or after signing out", async () => {
    for (const userId of ["user_2", null]) {
      const d = deps({ userId });
      await expect(applyWatchChange(change, d)).resolves.toBe("handled");
      expect(d.saveSession).not.toHaveBeenCalled();
    }
  });

  it("keeps a later edit made on the iPhone", async () => {
    const d = deps({ readEditTimes: async () => ({ sessions: { [saved.id]: 1_500 }, resets: {} }) });
    await expect(applyWatchChange(change, d)).resolves.toBe("handled");
    expect(d.saveSession).not.toHaveBeenCalled();
  });

  it("applies a change made after the last iPhone edit", async () => {
    const d = deps({ readEditTimes: async () => ({ sessions: { [saved.id]: 500 }, resets: {} }) });
    await applyWatchChange(change, d);
    expect(d.saveSession).toHaveBeenCalledTimes(1);
  });

  it.each([MEET, "*"])("does not bring back a session cleared later by a reset of %s", async (reset) => {
    const d = deps({ readEditTimes: async () => ({ sessions: {}, resets: { [reset]: 1_500 } }) });
    await applyWatchChange(change, d);
    expect(d.saveSession).not.toHaveBeenCalled();
  });

  it("waits while the schedule cannot be read", async () => {
    const d = deps({ readSchedule: async () => ({ schedule: [], isCurrent: false }) });
    await expect(applyWatchChange(change, d)).resolves.toBe("waiting");
  });

  it("gives up on a session the current schedule no longer has", async () => {
    const d = deps();
    await expect(applyWatchChange({ ...change, session_number: 9 }, d)).resolves.toBe("handled");
    expect(d.saveSession).not.toHaveBeenCalled();
  });

  it("waits for a current schedule when only an older copy lacks the session", async () => {
    const d = deps({ readSchedule: async () => ({ schedule: SCHEDULE, isCurrent: false }) });
    await expect(applyWatchChange({ ...change, session_number: 9 }, d)).resolves.toBe("waiting");
  });

  it.each(["save", "remove"] as const)("waits when the iPhone could not store the %s", async (op) => {
    const d = deps({ saveSession: async () => false, removeSession: async () => false });
    await expect(applyWatchChange({ ...change, op }, d)).resolves.toBe("waiting");
  });

  it.each(["save", "remove"] as const)("is done with a %s that was refused or overtaken", async (op) => {
    const readEditTimes = jest
      .fn<Promise<SessionEditTimes>, [string]>()
      .mockResolvedValueOnce(NO_EDITS)
      .mockResolvedValue({ sessions: { [saved.id]: change.changed_at_ms }, resets: {} });
    const d = deps({ readEditTimes, saveSession: async () => false, removeSession: async () => false });
    await expect(applyWatchChange({ ...change, op }, d)).resolves.toBe("handled");
  });
});

describe("watchChangesApplied", () => {
  it("answers the changes it handled and goes on past one that failed", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const readSchedule = jest.fn<Promise<LatestSchedule>, [string]>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(CURRENT);
    const handled = await applyWatchChanges([change, { ...change, id: "c2" }], deps({ readSchedule }));
    expect(handled).toEqual(["c2"]);
    warn.mockRestore();
  });

  it("goes on past a change that hits a bug", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const malformed = { schedule: [null], isCurrent: true } as unknown as LatestSchedule;
    const readSchedule = jest.fn<Promise<LatestSchedule>, [string]>().mockResolvedValueOnce(malformed).mockResolvedValue(CURRENT);
    await expect(applyWatchChanges([change, { ...change, id: "c2" }], deps({ readSchedule }))).resolves.toEqual(["c2"]);
    expect(warn).toHaveBeenCalledWith("[Watch] A change is still waiting", expect.any(TypeError));
    warn.mockRestore();
  });
});
