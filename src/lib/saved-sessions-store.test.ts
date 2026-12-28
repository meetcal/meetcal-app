import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearAccountDeleted, markAccountDeleted } from "@/lib/deleted-accounts";
import { promised } from "@/test-support/promising";
import {
  clearSavedSessionsCache,
  createSavedSessionsCache,
  normalizeStoredSession,
  parseStoredSessions,
  sessionDataWritten,
  storedSessions,
  storedSessionsShown,
  UnconfirmedSessionWrite,
  type SavedSession,
  type SavedSessionsStore,
} from "@/lib/saved-sessions-store";
import { commitStoredSessions, readStoredSessions, removeStoredSessions } from "@/test-support/promised";
import { getSavedSessionsKey } from "@/utils/session";
import { itemAt } from "@/test-support/checked-access";

const USER = "user_1";
const OTHER = "user_2";

const session = (overrides: Partial<SavedSession> = {}): SavedSession => ({
  id: "Test-Meet-1-Red",
  meet: "Test Meet" as never,
  sessionNumber: 1,
  platform: "Red",
  weightClass: "71kg",
  startTime: "10:00 AM",
  weighInTime: "8:00 AM",
  date: "2099-06-20",
  ...overrides,
});

function makeStore(active: string | null = USER) {
  const published: SavedSession[][] = [];
  const state = { active };
  const store: SavedSessionsStore = {
    cache: createSavedSessionsCache(),
    isActive: (userId) => state.active === userId,
    publish: (sessions) => published.push(sessions),
  };
  return { store, published, state };
}

const getItem = AsyncStorage.getItem as jest.MockedFunction<typeof AsyncStorage.getItem>;
const readItem = getItem.getMockImplementation()!;
const setItem = AsyncStorage.setItem as jest.MockedFunction<typeof AsyncStorage.setItem>;

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

describe("normalizeStoredSession", () => {
  it("rejects non-objects and rows with no identity", () => {
    expect(normalizeStoredSession(null)).toBeNull();
    expect(normalizeStoredSession([])).toBeNull();
    expect(normalizeStoredSession("row")).toBeNull();
    expect(normalizeStoredSession({ ...session(), id: " " })).toBeNull();
    expect(normalizeStoredSession({ ...session(), meet: "" })).toBeNull();
    expect(normalizeStoredSession({ ...session(), platform: null })).toBeNull();
    expect(normalizeStoredSession({ ...session(), sessionNumber: 1.5 })).toBeNull();
    expect(normalizeStoredSession({ ...session(), sessionNumber: 0 })).toBeNull();
    expect(normalizeStoredSession({ ...session(), sessionNumber: "0" })).toBeNull();
    expect(normalizeStoredSession({ ...session(), sessionNumber: 1 })).not.toBeNull();
    expect(normalizeStoredSession({ ...session(), sessionNumber: "" })).toBeNull();
  });

  it("defaults nullable text fields and coerces a numeric-string session number", () => {
    const row = normalizeStoredSession({
      ...session(),
      sessionNumber: "7",
      weightClass: null,
      startTime: undefined,
      notes: null,
      athleteName: 3,
      athleteNames: ["A", 2, "B"],
    });
    expect(row).toEqual({
      ...session(),
      sessionNumber: 7,
      weightClass: "",
      startTime: "",
      athleteNames: ["A", "B"],
    });
    expect(row).not.toHaveProperty("notes");
    expect(row).not.toHaveProperty("athleteName");
  });
});

describe("normalizeStoredSession fields", () => {
  it("keeps only the fields a saved session declares", () => {
    const stored = { ...session(), notes: 42, athleteNames: "Jane Doe", addedByAnotherBuild: { nested: true } };

    expect(normalizeStoredSession(stored)).toEqual(session());
  });
});

describe("parseStoredSessions", () => {
  it("treats missing, malformed and non-array values as empty", () => {
    expect(parseStoredSessions(null)).toEqual([]);
    expect(parseStoredSessions("{not json")).toEqual([]);
    expect(parseStoredSessions('{"id":"x"}')).toEqual([]);
  });

  it("keeps valid rows and drops the rest", () => {
    const raw = JSON.stringify([session(), { id: "" }, session({ id: "b" })]);
    expect(parseStoredSessions(raw).map((s) => s.id)).toEqual(["Test-Meet-1-Red", "b"]);
  });

  it("keeps the first row of a session stored twice", () => {
    const raw = JSON.stringify([session({ notes: "first" }), session({ notes: "second" })]);
    const parsed = parseStoredSessions(raw);
    expect(parsed).toHaveLength(1);
    expect(itemAt(parsed, 0).notes).toBe("first");
  });
});

describe("storedSessions / sessionsCommitted", () => {
  it("returns nothing without a user", async () => {
    const { store } = makeStore();
    expect(await readStoredSessions(store, null)).toEqual([]);
    expect(getItem).not.toHaveBeenCalled();
  });

  it("serves the cached list for the same owner and re-reads when forced", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    const { store } = makeStore();
    const first = await readStoredSessions(store, USER);
    getItem.mockClear();
    expect(await readStoredSessions(store, USER)).toBe(first);
    expect(getItem).not.toHaveBeenCalled();
    expect(await readStoredSessions(store, USER, true)).toBe(first);
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  it("never serves one user's cached list for another user", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    const { store, state } = makeStore();
    await readStoredSessions(store, USER);
    state.active = OTHER;
    expect(await readStoredSessions(store, OTHER)).toEqual([]);
    expect(store.cache.owner).toBe(OTHER);
  });

  it("caches a list for its new owner even when it equals the last user's", async () => {
    const stored = JSON.stringify([session()]);
    await AsyncStorage.setItem(getSavedSessionsKey(USER), stored);
    await AsyncStorage.setItem(getSavedSessionsKey(OTHER), stored);
    const { store, state } = makeStore();
    await readStoredSessions(store, USER);
    state.active = OTHER;
    expect(await readStoredSessions(store, OTHER)).toEqual([session()]);
    expect(store.cache.owner).toBe(OTHER);
  });

  it("does not cache a read for a user who is no longer active", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    const { store } = makeStore(OTHER);
    expect(await readStoredSessions(store, USER)).toHaveLength(1);
    expect(store.cache.owner).toBeNull();
  });

  it("writes, caches and publishes, and skips an identical rewrite", async () => {
    const { store, published } = makeStore();
    await commitStoredSessions(store, USER, [session()]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(getSavedSessionsKey(USER))).toBe(JSON.stringify([session()]));
    await commitStoredSessions(store, USER, [session()]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(published).toHaveLength(2);
  });

  it("republishes the list already published when the content is unchanged", async () => {
    const { store, published } = makeStore();
    await commitStoredSessions(store, USER, [session()]);
    await commitStoredSessions(store, USER, [session()]);
    expect(published[1]).toBe(published[0]);
  });

  it("writes a list that equals the one still cached for another user", async () => {
    const { store, state } = makeStore();
    await commitStoredSessions(store, USER, [session()]);
    state.active = OTHER;
    await commitStoredSessions(store, OTHER, [session()]);
    expect(await AsyncStorage.getItem(getSavedSessionsKey(OTHER))).toBe(JSON.stringify([session()]));
  });

  it("does nothing for a user who is not active", async () => {
    const { store, published } = makeStore(OTHER);
    await commitStoredSessions(store, USER, [session()]);
    await commitStoredSessions(store, null, [session()]);
    expect(setItem).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });
});

describe("storedSessionsRemoved", () => {
  it("removes the key and publishes an empty list for the active user", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    const { store, published } = makeStore();
    await removeStoredSessions(store, USER);
    expect(await AsyncStorage.getItem(getSavedSessionsKey(USER))).toBeNull();
    expect(store.cache).toEqual({ owner: USER, raw: null, sessions: [] });
    expect(published).toEqual([[]]);
  });

  it("fails and keeps the shown list when the key is still there afterwards", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    jest.mocked(AsyncStorage.removeItem).mockResolvedValueOnce(undefined);
    const { store, published } = makeStore();
    await expect(removeStoredSessions(store, USER)).rejects.toThrow("Saved sessions: removal did not persist");
    expect(published).toEqual([]);
  });

  it("ends quietly when the user changed while the key was removed", async () => {
    const { store, published, state } = makeStore();
    jest.mocked(AsyncStorage.removeItem).mockImplementationOnce(async () => {
      state.active = OTHER;
    });
    getItem.mockRejectedValueOnce(new Error("disk"));
    await expect(removeStoredSessions(store, USER)).resolves.toBeUndefined();
    getItem.mockReset().mockImplementation(readItem);
    expect(published).toEqual([]);
  });

  it("does not show an empty list to a user who signed in during the removal", async () => {
    const { store, published, state } = makeStore();
    getItem.mockImplementationOnce(async () => {
      state.active = OTHER;
      return null;
    });
    await removeStoredSessions(store, USER);
    expect(published).toEqual([]);
    expect(store.cache.owner).toBeNull();
  });
});

describe("sessionDataWritten", () => {
  const write = () => promised(sessionDataWritten(USER, "key", "new")).catch((error: unknown) => error);

  it("fails with the storage error when the old value is still stored", async () => {
    const full = new Error("disk full");
    setItem.mockRejectedValueOnce(full);
    expect(await write()).toBe(full);
  });

  it("cannot tell whether it wrote when the reads after it disagree", async () => {
    const full = new Error("disk full");
    setItem.mockRejectedValueOnce(full);
    getItem.mockResolvedValueOnce("old").mockResolvedValueOnce("other").mockResolvedValueOnce("old");
    const failure = await write();
    expect(failure).toBeInstanceOf(UnconfirmedSessionWrite);
    expect((failure as Error).cause).toBe(full);
  });

  it("cannot tell whether it wrote when a read after it fails", async () => {
    getItem.mockRejectedValueOnce(new Error("disk")).mockResolvedValueOnce("old").mockResolvedValueOnce("old");
    expect(await write()).toBeInstanceOf(UnconfirmedSessionWrite);
  });

  it("removes what a failed write may have left when the account was deleted meanwhile", async () => {
    setItem.mockImplementationOnce(async () => markAccountDeleted(USER));
    for (let read = 0; read < 3; read += 1) getItem.mockRejectedValueOnce(new Error("disk"));
    const failure = await write();
    clearAccountDeleted(USER);
    expect(failure).toBeInstanceOf(UnconfirmedSessionWrite);
    expect(AsyncStorage.removeItem).toHaveBeenCalledWith("key");
  });

  it("trusts what is stored over the error the write gave", async () => {
    setItem.mockImplementationOnce(async () => {
      getItem.mockResolvedValueOnce("new");
      throw new Error("timed out");
    });
    expect(await write()).toBeUndefined();
  });
});

describe("storedSessionsShown", () => {
  it("does not show a list that was read for the previous user", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    const { store, published } = makeStore(OTHER);
    await promised(storedSessionsShown(store, USER, storedSessions(store, USER, true)));
    expect(published).toEqual([]);
  });

  it("logs a bug in showing the list instead of throwing it", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new TypeError("not a function");
    const { store } = makeStore();
    store.publish = () => {
      throw bug;
    };
    await promised(storedSessionsShown(store, USER, storedSessions(store, USER, true)));
    expect(errorSpy).toHaveBeenCalledWith("Error loading saved sessions from AsyncStorage fallback:", bug);
    errorSpy.mockRestore();
  });

  it("publishes the stored list", async () => {
    await AsyncStorage.setItem(getSavedSessionsKey(USER), JSON.stringify([session()]));
    const { store, published } = makeStore();
    await promised(storedSessionsShown(store, USER, storedSessions(store, USER, true)));
    expect(published).toEqual([[session()]]);
    expect(store.cache.owner).toBe(USER);
  });

  it("does not cancel the device's reminders by publishing an empty list when storage fails", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    getItem.mockRejectedValueOnce(new Error("disk"));
    const { store, published } = makeStore();
    await promised(storedSessionsShown(store, USER, storedSessions(store, USER, true)));
    expect(published).toEqual([]);
    errorSpy.mockRestore();
  });

  it("does not blank another user's list when the read fails after a switch", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    getItem.mockRejectedValueOnce(new Error("disk"));
    const { store, published } = makeStore("user_2");
    await promised(storedSessionsShown(store, USER, storedSessions(store, USER, true)));
    expect(published).toEqual([]);
    errorSpy.mockRestore();
  });
});

describe("clearSavedSessionsCache", () => {
  it("forgets the list and its owner", () => {
    const cache = { owner: USER, raw: "[]", sessions: [session()] };
    clearSavedSessionsCache(cache);
    expect(cache).toEqual({ owner: null, raw: null, sessions: [] });
  });
});
