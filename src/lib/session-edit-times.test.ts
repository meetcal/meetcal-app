import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  getSessionEditTimesKey,
  lastEditedAtMs,
  MAX_SESSION_EDIT_TIMES,
  readSessionEditTimes,
  recordSessionEdits,
  recordSessionsReset,
} from "@/lib/session-edit-times";

let mockHasWatch = true;
jest.mock("@/utils/watchBridge", () => ({ hasWatchBridge: () => mockHasWatch }));

const USER = "user_1";

describe("session edit times", () => {
  beforeEach(async () => {
    mockHasWatch = true;
    await AsyncStorage.clear();
  });

  it("answers the latest of a session's edit and the resets that cover it", async () => {
    await recordSessionEdits(USER, ["a", "b"], 100);
    await recordSessionEdits(USER, ["a"], 200);
    const times = await readSessionEditTimes(USER);
    expect(lastEditedAtMs(times, "a", "Meet")).toBe(200);
    expect(lastEditedAtMs(times, "b", "Meet")).toBe(100);
    expect(lastEditedAtMs(times, "never", "Meet")).toBe(0);

    await recordSessionsReset(USER, "Meet");
    const afterReset = await readSessionEditTimes(USER);
    expect(lastEditedAtMs(afterReset, "a", "Meet")).toBeGreaterThan(200);
    expect(lastEditedAtMs(afterReset, "a", "Other")).toBe(200);

    await recordSessionsReset(USER, null);
    expect(lastEditedAtMs(await readSessionEditTimes(USER), "a", "Other")).toBeGreaterThan(200);
  });

  it("keeps the newest edits once there are too many", async () => {
    const ids = Array.from({ length: MAX_SESSION_EDIT_TIMES }, (_, index) => `old-${index}`);
    await recordSessionEdits(USER, ids, 100);
    await recordSessionEdits(USER, ["new"], 200);
    const { sessions } = await readSessionEditTimes(USER);
    expect(Object.keys(sessions)).toHaveLength(MAX_SESSION_EDIT_TIMES);
    expect(sessions.new).toBe(200);
  });

  it("reads damaged storage as no edits", async () => {
    await AsyncStorage.setItem(getSessionEditTimesKey(USER), "{");
    await expect(readSessionEditTimes(USER)).resolves.toEqual({ sessions: {}, resets: {} });
    await AsyncStorage.setItem(getSessionEditTimesKey(USER), JSON.stringify({ sessions: { a: "1", b: 2 } }));
    await expect(readSessionEditTimes(USER)).resolves.toEqual({ sessions: { b: 2 }, resets: {} });
  });

  it("writes nothing on a device that cannot have a watch", async () => {
    mockHasWatch = false;
    await recordSessionEdits(USER, ["a"], 100);
    await expect(AsyncStorage.getItem(getSessionEditTimesKey(USER))).resolves.toBeNull();
  });

  it("does not fail the save when the time cannot be stored", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const setItem = jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk full"));
    await expect(recordSessionEdits(USER, ["a"], 100)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    setItem.mockRestore();
    warn.mockRestore();
  });
});
