import AsyncStorage from "@react-native-async-storage/async-storage";

import { clearAccountDeleted, markAccountDeleted } from "@/lib/deleted-accounts";
import { getSessionEditTimesKey, hasEditSince, MAX_SESSION_EDIT_TIMES } from "@/lib/session-edit-times";
import { readSessionEditTimes, recordSessionEdits, recordSessionsReset } from "@/test-support/promised";

let mockHasWatch = true;
jest.mock("@/utils/watchBridge", () => ({ hasWatchBridge: () => mockHasWatch }));

const USER = "user_1";

describe("session edit times", () => {
  beforeEach(async () => {
    mockHasWatch = true;
    await AsyncStorage.clear();
  });

  it("knows a session was edited since a time by its own edits and the resets that cover it", async () => {
    await recordSessionEdits(USER, ["a"], 200);
    const times = await readSessionEditTimes(USER);
    expect(hasEditSince(times, "a", "Meet", 200)).toBe(true);
    expect(hasEditSince(times, "a", "Meet", 201)).toBe(false);
    expect(hasEditSince(times, "never", "Meet", 1)).toBe(false);

    await recordSessionsReset(USER, "Meet");
    const afterReset = await readSessionEditTimes(USER);
    expect(hasEditSince(afterReset, "a", "Meet", 201)).toBe(true);
    expect(hasEditSince(afterReset, "a", "Other", 201)).toBe(false);

    await recordSessionsReset(USER, null);
    expect(hasEditSince(await readSessionEditTimes(USER), "a", "Other", 201)).toBe(true);
  });

  it("keeps the later time when an older edit is recorded after it", async () => {
    await recordSessionEdits(USER, ["a"], 200);
    await recordSessionEdits(USER, ["a"], 100);
    await recordSessionsReset(USER, "Meet", 200);
    await recordSessionsReset(USER, "Meet", 100);
    expect(await readSessionEditTimes(USER)).toEqual({ sessions: { a: 200 }, resets: { Meet: 200 } });
  });

  it("keeps both of two edits recorded at once, however long the second one waits for its read", async () => {
    const getItem = jest.mocked(AsyncStorage.getItem);
    const readItem = getItem.getMockImplementation()!;
    let first = Promise.resolve();
    let reads = 0;
    getItem.mockImplementation(async (key) => {
      reads += 1;
      const readsBeforeTheFirstEditIsStored = reads === 2 && (await readItem(key)) === null;
      const stored = await readItem(key);
      if (readsBeforeTheFirstEditIsStored) await first;
      return stored;
    });
    first = recordSessionEdits(USER, ["a"], 100);
    await Promise.all([first, recordSessionEdits(USER, ["b"], 200)]);
    getItem.mockImplementation(readItem);
    expect((await readSessionEditTimes(USER)).sessions).toEqual({ a: 100, b: 200 });
  });

  it("stores nothing for a deleted account", async () => {
    markAccountDeleted("user_gone");
    await recordSessionEdits("user_gone", ["a"], 100);
    await expect(AsyncStorage.getItem(getSessionEditTimesKey("user_gone"))).resolves.toBeNull();
    clearAccountDeleted("user_gone");
    expect(await readSessionEditTimes("user_gone")).toEqual({ sessions: {}, resets: {} });
  });

  it("keeps the newest edits once there are too many", async () => {
    const ids = Array.from({ length: MAX_SESSION_EDIT_TIMES }, (_, index) => `old-${index}`);
    await recordSessionEdits(USER, ids, 100);
    await recordSessionEdits(USER, ["new"], 200);
    const { sessions } = await readSessionEditTimes(USER);
    expect(Object.keys(sessions)).toHaveLength(MAX_SESSION_EDIT_TIMES);
    expect(sessions.new).toBe(200);

    for (const meet of [...ids, "new"]) await recordSessionsReset(USER, meet, meet === "new" ? 200 : 100);
    const { resets } = await readSessionEditTimes(USER);
    expect(Object.keys(resets)).toHaveLength(MAX_SESSION_EDIT_TIMES);
    expect(resets.new).toBe(200);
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

  it("still knows when an edit happened after its time could not be stored, and stores it with the next one", async () => {
    await recordSessionEdits(USER, ["kept"], 50);
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("disk full"));
    await expect(recordSessionEdits(USER, ["a"], 100)).rejects.toThrow("disk full");
    expect((await readSessionEditTimes(USER)).sessions).toEqual({ kept: 50, a: 100 });
    await recordSessionEdits(USER, ["b"], 200);
    const stored = JSON.parse((await AsyncStorage.getItem(getSessionEditTimesKey(USER)))!);
    expect(stored.sessions).toEqual({ kept: 50, a: 100, b: 200 });
  });
});
