import { MAX_SAVED_SESSION_ATHLETE_NAMES } from "../../convex/lib/requestLimits";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Crypto from "expo-crypto";
import { clearAccountDeleted, markAccountDeleted } from "@/lib/deleted-accounts";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { mockDeleteSavedSession as mockDelete, mockDeleteSavedSessions as mockDeleteAll, mockPutSavedSession as mockPut } from "@/test-support/mocked-saved-sessions-api";
import { MeetCalApiError } from "@/lib/api/meetcal-api";
import { capAthleteNames, countPendingWrites, getSavedSessionsOutboxKey, mergeServerSessions, RESET_ALL_MEETS, sessionPutQueued, toSavedSessionBody } from "@/lib/saved-sessions-outbox";
import { adoptPreOutboxSessions, clearSessionPending, finishLocalEdit, flushOutbox, markResetPending, markSessionBatch, markSessionDelete, markSessionPut, readOutbox, requeueLostSessions } from "@/test-support/promised-outbox";
import { newDeviceId } from "@/lib/device-id";
import { describeTokenClaims, tokenBelongsTo } from "@/lib/token-claims";
import { itemAt, valueAt } from "@/test-support/checked-access";

jest.mock("@/lib/api/saved-sessions-api", () => jest.requireActual<typeof import("@/test-support/mocked-saved-sessions-api")>("@/test-support/mocked-saved-sessions-api").mockedSavedSessionsApi);

const USER = "user_1";

function session(id: string, overrides: Partial<SavedSession> = {}): SavedSession {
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

beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
  clearAccountDeleted(USER);
});

const OTHER = "Other Meet";

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub })}.sig`;
}
const TOKEN = jwtFor(USER);
const getToken = async () => TOKEN;

function ids(sessions: SavedSession[]): string[] {
  return sessions.map((s) => s.id);
}

describe("describeTokenClaims", () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

  it("reports issuer, origin, audience and time to expiry, never the subject", () => {
    const token = `${part({ alg: "RS256" })}.${part({
      sub: "user_secret",
      iss: "https://dev.clerk.test",
      azp: "https://meetcal.app",
      exp: 1_000_060,
    })}.sig`;

    const described = describeTokenClaims(token, 1_000_000_000);

    expect(described).toEqual({
      iss: "https://dev.clerk.test",
      azp: "https://meetcal.app",
      aud: undefined,
      expiresInSeconds: 60,
    });
    expect(JSON.stringify(described)).not.toContain("user_secret");
  });

  it("returns null for an unreadable token", () => {
    expect(describeTokenClaims("")).toBeNull();
    expect(describeTokenClaims("a.!!!.c")).toBeNull();
    expect(describeTokenClaims(`x.${part(["not", "an", "object"])}.y`)).toBeNull();
  });
});

describe("outbox bookkeeping", () => {
  it("marks, counts and clears by rev", async () => {
    const rev = await markSessionPut(USER, session("a"));
    expect(countPendingWrites(await readOutbox(USER))).toBe(1);

    const newer = await markSessionDelete(USER, "a", "Test Meet");
    await clearSessionPending(USER, "a", rev);
    expect((await readOutbox(USER)).sessions.a).toEqual({ op: "delete", rev: newer, meet: "Test Meet" });

    await clearSessionPending(USER, "a", newer);
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("never reuses a rev after the outbox empties", async () => {
    const first = await markSessionPut(USER, session("a"));
    await clearSessionPending(USER, "a", first);
    const second = await markSessionPut(USER, session("b"));
    expect(second).toBeGreaterThan(first);
  });

  it("serialises concurrent marks so none is lost", async () => {
    await Promise.all(["a", "b", "c", "d"].map((id) => markSessionPut(USER, session(id))));
    expect(Object.keys((await readOutbox(USER)).sessions).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("a meet reset supersedes that meet's earlier entries only", async () => {
    await markSessionPut(USER, session("in-meet"));
    await markSessionPut(USER, session("elsewhere", { meet: OTHER as never }));
    await markResetPending(USER, "Test Meet");
    const outbox = await readOutbox(USER);
    expect(Object.keys(outbox.sessions)).toEqual(["elsewhere"]);
    expect(Object.keys(outbox.resets)).toEqual(["Test Meet"]);
  });

  it("a reset-all wipes per-session entries and earlier resets", async () => {
    await markSessionPut(USER, session("a"));
    await markResetPending(USER, OTHER);
    await markResetPending(USER, null);
    const outbox = await readOutbox(USER);
    expect(outbox.sessions).toEqual({});
    expect(Object.keys(outbox.resets)).toEqual([RESET_ALL_MEETS]);
  });

  it.each([
    "{",
    "[]",
    '{"sessions":[1],"resets":"x","nextRev":-1}',
    '{"sessions":{"a":{"op":"nope","rev":1}}}',
    '{"sessions":{"a":{"op":"put","rev":1,"meet":"M"}}}',
  ])("treats malformed storage %s as empty", async (raw) => {
    await AsyncStorage.setItem(getSavedSessionsOutboxKey(USER), raw);
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });
});

describe("install id for the server's write ordering", () => {
  const DEVICE = /^[A-Za-z0-9_-]{8,64}$/;

  it("uses the platform's secure UUID when it has one", () => {
    jest.spyOn(Crypto, "randomUUID").mockReturnValue("5b1f3c1e-8f0a-4c55-9d43-2b6f8f6e9a10");
    expect(newDeviceId()).toBe("5b1f3c1e-8f0a-4c55-9d43-2b6f8f6e9a10");
  });

  it.each([undefined, "not a uuid!", () => { throw new Error("no native module"); }])(
    "falls back to Math.random when the UUID is %p",
    (answer) => {
      const spy = jest.spyOn(Crypto, "randomUUID");
      if (typeof answer === "function") spy.mockImplementation(answer);
      else spy.mockReturnValue(answer as never);
      expect(newDeviceId()).toMatch(/^[0-9a-f]{32}$/);
    },
  );

  it("makes a random id of the allowed shape", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newDeviceId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(DEVICE);
  });

  it("is stored by the first write and kept through later writes and clears", async () => {
    expect((await readOutbox(USER)).device).toBeUndefined();
    const rev = await markSessionPut(USER, session("a"));
    const { device } = await readOutbox(USER);
    expect(device).toMatch(DEVICE);

    await clearSessionPending(USER, "a", rev);
    await markResetPending(USER, null);
    expect((await readOutbox(USER)).device).toBe(device);
    await markSessionPut("user_2", session("b"));
    expect((await readOutbox("user_2")).device).not.toBe(device);
  });

  it.each([
    ["reads as empty", "{corrupt"],
    ["keeps its id but lost its counter", (device: string) => JSON.stringify({ sessions: {}, resets: {}, device })],
  ])("starts a new id with the counter when the stored outbox %s", async (_, stored) => {
    await markSessionPut(USER, session("a"));
    const before = await readOutbox(USER);
    const raw = typeof stored === "string" ? stored : stored(before.device as string);
    await AsyncStorage.setItem(getSavedSessionsOutboxKey(USER), raw);

    await markSessionPut(USER, session("b"));

    const after = await readOutbox(USER);
    expect(after.device).toMatch(DEVICE);
    expect(after.device).not.toBe(before.device);
  });

  it("numbers writes past the clock, so a counter restored from a backup still moves past the revs it sent", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const first = await markSessionPut(USER, session("a"));
    expect(first).toBe(1_800_000_000_000);
    const backup = await AsyncStorage.getItem(getSavedSessionsOutboxKey(USER));
    expect(await markSessionPut(USER, session("b"))).toBe(first + 1);
    now.mockReturnValue(1_800_000_060_000);
    const later = await markSessionDelete(USER, "a", "Test Meet");

    await AsyncStorage.setItem(getSavedSessionsOutboxKey(USER), backup as string);
    now.mockReturnValue(1_800_003_600_000);
    const afterRestore = await markSessionPut(USER, session("a"));
    expect(afterRestore).toBeGreaterThan(later);

    now.mockReturnValue(1_000);
    expect(await markSessionPut(USER, session("c"))).toBe(afterRestore + 1);
  });

  it("stores an id before sending an outbox an older build wrote", async () => {
    await AsyncStorage.setItem(
      getSavedSessionsOutboxKey(USER),
      JSON.stringify({ sessions: { a: { op: "delete", rev: 4, meet: "Test Meet" } }, resets: {}, nextRev: 5 }),
    );

    await flushOutbox(USER, getToken);

    const { device } = await readOutbox(USER);
    expect(device).toMatch(DEVICE);
    expect(mockDelete).toHaveBeenCalledWith(TOKEN, "a", { device, rev: 4, ackThrough: 3 });
  });

  it("does not report an edit as answered while a refused newer one can bring it back", async () => {
    const older = await markSessionPut(USER, session("a"));
    const edit = { ids: ["a"], at: 1 };
    const newer = await markSessionPut(USER, session("a", { notes: "newer" }), edit);
    await finishLocalEdit(USER, newer + 1);
    mockPut.mockRejectedValueOnce(new MeetCalApiError("too long", 400, ""));
    await flushOutbox(USER, getToken);
    expect(mockPut.mock.calls.map(([, , , revision]) => revision)).toEqual([
      { device: expect.any(String), rev: newer, ackThrough: older - 1 },
      { device: expect.any(String), rev: older, ackThrough: older - 1 },
    ]);
  });

  it("does not report an edit as answered while an older one still waits to be sent", async () => {
    const waiting = await markSessionPut(USER, session("a"));
    const next = await markSessionPut(USER, session("b"));
    mockPut.mockRejectedValueOnce(new MeetCalApiError("unavailable", 500, ""));

    expect(await flushOutbox(USER, getToken)).toMatchObject({ delivered: 1, remaining: 1 });

    expect(mockPut).toHaveBeenLastCalledWith(TOKEN, "b", expect.anything(), {
      device: expect.any(String),
      rev: next,
      ackThrough: waiting - 1,
    });
  });

  it("holds the queue when storage will not keep the id", async () => {
    await AsyncStorage.setItem(
      getSavedSessionsOutboxKey(USER),
      JSON.stringify({ sessions: { a: { op: "delete", rev: 4, meet: "Test Meet" } }, resets: {}, nextRev: 5 }),
    );
    const setItem = AsyncStorage.setItem as jest.Mock;
    setItem.mockImplementationOnce(async () => undefined);

    const result = await flushOutbox(USER, getToken);

    expect(mockDelete).not.toHaveBeenCalled();
    expect(result.remaining).toBe(1);
  });

  it("ignores a stored id of the wrong shape, and sends a rev the server cannot take unordered", async () => {
    await AsyncStorage.setItem(
      getSavedSessionsOutboxKey(USER),
      JSON.stringify({ sessions: { a: { op: "delete", rev: 0, meet: "Test Meet" } }, resets: {}, nextRev: 1, device: "has spaces!" }),
    );
    expect((await readOutbox(USER)).device).toBeUndefined();

    await flushOutbox(USER, getToken);

    expect((await readOutbox(USER)).device).toMatch(DEVICE);
    expect(mockDelete).toHaveBeenCalledWith(TOKEN, "a", undefined);
  });
});

describe("unreadable storage", () => {
  const getItem = AsyncStorage.getItem as jest.Mock;
  let original: ((...args: unknown[]) => unknown) | undefined;
  beforeEach(() => {
    original = getItem.getMockImplementation();
  });
  afterEach(() => {
    getItem.mockImplementation(original);
  });

  it("fails a mark instead of overwriting the queue with an empty one", async () => {
    await markSessionPut(USER, session("queued"));
    getItem.mockRejectedValueOnce(new Error("io"));

    await expect(markSessionPut(USER, session("new"))).rejects.toThrow("io");

    expect(Object.keys((await readOutbox(USER)).sessions)).toEqual(["queued"]);
  });

  it("stops a flush with the queue intact", async () => {
    await markSessionPut(USER, session("queued"));
    getItem.mockRejectedValue(new Error("io"));

    const result = await flushOutbox(USER, getToken);
    getItem.mockImplementation(original);

    expect(mockPut).not.toHaveBeenCalled();
    expect(result.remaining).toBeGreaterThan(0);
    expect(Object.keys((await readOutbox(USER)).sessions)).toEqual(["queued"]);
  });
});

describe("an edit waiting for the list on this device", () => {
  const edit = (id: string) => ({ ids: [id], at: 100 });

  it("refuses a second edit until the first is finished", async () => {
    await markSessionPut(USER, session("a"), edit("a"));

    await expect(markSessionPut(USER, session("b"), edit("b"))).rejects.toThrow("local edit unavailable");

    expect(await readOutbox(USER)).toMatchObject({ sessions: { a: { op: "put" } }, local: edit("a") });
    expect(Object.keys((await readOutbox(USER)).sessions)).toEqual(["a"]);
  });

  it("is finished only by the edit that is waiting", async () => {
    await markSessionPut(USER, session("a"), edit("a"));
    const { nextRev } = await readOutbox(USER);

    await finishLocalEdit(USER, nextRev - 1);
    expect((await readOutbox(USER)).local).toEqual(edit("a"));

    await finishLocalEdit(USER, nextRev);
    expect((await readOutbox(USER)).local).toBeUndefined();
  });

  it("is refused for a deleted account", async () => {
    markAccountDeleted(USER);

    await expect(markSessionPut(USER, session("a"), edit("a"))).rejects.toThrow("local edit unavailable");
  });
});

it("fails, and does not crash, on a session it cannot read", async () => {
  await expect(Effect.runPromise(Effect.flip(sessionPutQueued(USER, session("a", { sessionNumber: 0 }))))).resolves.toMatchObject({
    message: expect.stringContaining("unreadable session body"),
  });
});

describe("persisted PUT bodies", () => {
  it("normalizes an older-build body before it is replayed or merged", async () => {
    await AsyncStorage.setItem(
      getSavedSessionsOutboxKey(USER),
      JSON.stringify({
        nextRev: 3,
        resets: {},
        sessions: {
          legacy: {
            op: "put",
            rev: 1,
            meet: "Test Meet",
            session: {
              id: "legacy",
              meet: "Test Meet",
              sessionNumber: "4",
              platform: "Blue",
              weightClass: null,
              startTime: null,
              athleteNames: "Jane Doe",
            },
          },
          blank: {
            op: "put",
            rev: 2,
            meet: "Test Meet",
            session: { id: "  ", meet: "Test Meet", sessionNumber: 1, platform: "Red" },
          },
        },
      }),
    );

    const outbox = await readOutbox(USER);
    expect(Object.keys(outbox.sessions)).toEqual(["legacy"]);
    const body = valueAt(outbox.sessions, "legacy").session!;
    expect(body).toMatchObject({
      sessionNumber: 4,
      weightClass: "",
      startTime: "",
      weighInTime: "",
      date: "",
    });
    expect(body.athleteNames).toBeUndefined();

    const merged = mergeServerSessions([], outbox);
    expect(merged).toEqual([body]);

    await flushOutbox(USER, getToken);
    expect(mockPut).toHaveBeenCalledTimes(1);
    const sent = itemAt(mockPut.mock.calls, 0)[2];
    expect(sent.session_number).toBe(4);
    expect(sent.weight_class).toBe("");
    expect(sent.athlete_names).toBeUndefined();
  });
});

describe("mergeServerSessions", () => {
  it("keeps a pending PUT the server does not have yet, from the outbox body", async () => {
    await markSessionPut(USER, session("local-only"));
    const merged = mergeServerSessions([session("server-1")], await readOutbox(USER));
    expect(ids(merged)).toEqual(["server-1", "local-only"]);
  });

  it("prefers the pending version of a row the server also has", async () => {
    await markSessionPut(USER, session("shared", { notes: "local" }));
    const merged = mergeServerSessions([session("shared", { notes: "server" })], await readOutbox(USER));
    expect(itemAt(merged, 0).notes).toBe("local");
  });

  it("drops server rows pending delete or covered by a pending reset", async () => {
    await markSessionDelete(USER, "gone", "Test Meet");
    await markResetPending(USER, "Reset Meet");
    const merged = mergeServerSessions(
      [session("gone"), session("kept"), session("reset-me", { meet: "Reset Meet" as never })],
      await readOutbox(USER),
    );
    expect(ids(merged)).toEqual(["kept"]);
  });

  it("keeps a session saved after a still-pending reset of its meet", async () => {
    await markResetPending(USER, "Test Meet");
    await markSessionPut(USER, session("saved-after"));
    const merged = mergeServerSessions(
      [session("old-row"), session("saved-after")],
      await readOutbox(USER),
    );
    expect(ids(merged)).toEqual(["saved-after"]);
  });

  it("keeps one row for a session the server lists twice (legacy duplicate)", async () => {
    await markSessionPut(USER, session("pending-twice", { notes: "local" }));
    const merged = mergeServerSessions(
      [
        session("dup", { notes: "first" }),
        session("dup", { notes: "second" }),
        session("pending-twice", { notes: "server-a" }),
        session("pending-twice", { notes: "server-b" }),
      ],
      await readOutbox(USER),
    );
    expect(ids(merged)).toEqual(["dup", "pending-twice"]);
    expect(itemAt(merged, 0).notes).toBe("first");
    expect(itemAt(merged, 1).notes).toBe("local");
  });
});

describe("refused writes and the unsent ones they replaced", () => {
  afterEach(() => {
    mockPut.mockImplementation(async (_token, id) => ({ session_id: id, updated_at: 1 }));
    mockDeleteAll.mockImplementation(async () => ({ deleted_count: 0 }));
  });

  const save = (notes: string) => async () => {
    const row = session("a", { notes });
    return { target: "a", rev: await markSessionPut(USER, row, { ids: ["a"], at: 1 }) };
  };
  const reset = (meet: string | null) => async () => ({ target: meet ?? "*", rev: await markResetPending(USER, meet, { reset: meet, at: 1 }) });

  async function sendAll(edits: (() => Promise<{ target: string; rev: number }>)[], accepted: number[]) {
    const revs: number[] = [];
    for (const edit of edits) {
      revs.push((await edit()).rev);
      await finishLocalEdit(USER, (await readOutbox(USER)).nextRev);
    }
    const sent: number[] = [];
    const answer = (rev: number | undefined) => {
      const index = revs.indexOf(rev ?? -1);
      sent.push(index);
      return accepted.includes(index) ? Promise.resolve({} as never) : Promise.reject(new MeetCalApiError("invalid", 400, ""));
    };
    mockPut.mockImplementation((_token, _id, _body, revision) => answer(revision?.rev));
    mockDeleteAll.mockImplementation((_token, _meet, revision) => answer(revision?.rev));
    await flushOutbox(USER, async () => TOKEN);
    return sent;
  }

  it("does not send a save again after a newer reset of its meet was accepted", async () => {
    expect(await sendAll([save("v1"), reset(null), reset("Test Meet"), save("v2")], [2])).toEqual([1, 2, 3]);
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("falls back to the first save when everything after it is refused", async () => {
    const sent = await sendAll([save("v1"), reset(null), save("v2"), reset("Test Meet"), save("v3")], [0]);
    expect(sent.at(-1)).toBe(0);
    expect([...sent].sort()).toEqual([0, 1, 2, 3, 4]);
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("restores as many saves as an account can hold when a reset of them is refused", async () => {
    const rows = Array.from({ length: 500 }, (_, index) => session(`s${index}`));
    await markSessionBatch(USER, rows, { ids: [], at: 1 });
    await finishLocalEdit(USER, (await readOutbox(USER)).nextRev);
    const rev = await markResetPending(USER, null, { reset: null, at: 1 });
    await finishLocalEdit(USER, rev + 1);
    mockDeleteAll.mockRejectedValue(new MeetCalApiError("invalid", 400, ""));
    mockPut.mockRejectedValue(new MeetCalApiError("down", 503, ""));
    await flushOutbox(USER, async () => TOKEN);
    expect(countPendingWrites(await readOutbox(USER))).toBe(500);
  });
});

describe("adoptPreOutboxSessions", () => {
  it("skips a local row the outbox could not read back", async () => {
    expect(
      await adoptPreOutboxSessions(USER, true, [session("old"), session("bad", { sessionNumber: 0 })]),
    ).toBe(1);
    expect(Object.keys((await readOutbox(USER)).sessions)).toEqual(["old"]);
  });

  it("queues pre-outbox local rows once, only when the server is empty", async () => {
    expect(await adoptPreOutboxSessions(USER, true, [session("old")])).toBe(1);
    expect(Object.keys((await readOutbox(USER)).sessions)).toEqual(["old"]);

    expect(await adoptPreOutboxSessions(USER, true, [session("again")])).toBe(0);
    expect(Object.keys((await readOutbox(USER)).sessions)).toEqual(["old"]);
  });

  it("adopts nothing when the server already has rows", async () => {
    expect(await adoptPreOutboxSessions(USER, false, [session("local")])).toBe(0);
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });
});

describe("athlete name cap", () => {
  it("caps at the backend limit and leaves undefined alone", () => {
    const names = Array.from({ length: MAX_SAVED_SESSION_ATHLETE_NAMES + 10 }, (_, i) => `A${i}`);
    expect(capAthleteNames(names)).toHaveLength(MAX_SAVED_SESSION_ATHLETE_NAMES);
    expect(capAthleteNames(undefined)).toBeUndefined();
    expect(capAthleteNames(["one"])).toEqual(["one"]);
    expect(toSavedSessionBody(session("x", { athleteNames: names })).athlete_names).toHaveLength(
      MAX_SAVED_SESSION_ATHLETE_NAMES,
    );
  });
});

describe("tokenBelongsTo", () => {
  it("matches only the token's own subject and rejects unreadable tokens", () => {
    expect(tokenBelongsTo(jwtFor(USER), USER)).toBe(true);
    expect(tokenBelongsTo(jwtFor("user_2"), USER)).toBe(false);
    expect(tokenBelongsTo("token", USER)).toBe(false);
    expect(tokenBelongsTo("a.!!!.c", USER)).toBe(false);
    expect(tokenBelongsTo(`x.${Buffer.from("not json").toString("base64url")}.y`, USER)).toBe(false);
  });
});

describe("flushOutbox", () => {
  it("holds later writes for a meet whose reset failed, so the reset cannot delete them", async () => {
    await markResetPending(USER, "Test Meet");
    await markSessionPut(USER, session("saved-after"));
    await markSessionPut(USER, session("other-meet", { meet: OTHER as never }));
    mockDeleteAll.mockRejectedValueOnce(new MeetCalApiError("down", 503, ""));

    const result = await flushOutbox(USER, getToken);

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockPut).toHaveBeenCalledWith(TOKEN, "other-meet", expect.anything(), expect.anything());
    expect(result.remaining).toBe(2);

    await flushOutbox(USER, getToken);
    expect(mockDeleteAll.mock.invocationCallOrder[1]).toBeLessThan(
      itemAt(mockPut.mock.invocationCallOrder, 1),
    );
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("holds every meet's writes behind a reset-all whose clear was lost, then sends them after it", async () => {
    await markResetPending(USER, null);
    await markSessionPut(USER, session("saved-after"));
    (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(async () => undefined);

    await flushOutbox(USER, getToken);

    expect(mockDeleteAll).toHaveBeenCalledTimes(1);
    expect(mockPut).not.toHaveBeenCalled();
    expect(Object.keys((await readOutbox(USER)).resets)).toEqual([RESET_ALL_MEETS]);

    await flushOutbox(USER, getToken);
    expect(mockDeleteAll).toHaveBeenCalledTimes(2);
    expect(mockDeleteAll.mock.invocationCallOrder[1]).toBeLessThan(itemAt(mockPut.mock.invocationCallOrder, 0));
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("sends a write older than its meet's reset before the reset, not after it", async () => {
    await AsyncStorage.setItem(
      getSavedSessionsOutboxKey(USER),
      JSON.stringify({
        nextRev: 3,
        resets: { "Test Meet": 2 },
        sessions: { a: { op: "put", rev: 1, meet: "Test Meet", session: session("a") } },
      }),
    );

    await flushOutbox(USER, getToken);

    expect(mockPut.mock.invocationCallOrder[0]).toBeLessThan(itemAt(mockDeleteAll.mock.invocationCallOrder, 0));
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("sends a held write in the same flush once the server refuses its meet's reset", async () => {
    await markResetPending(USER, "Test Meet");
    await markSessionPut(USER, session("saved-after"));
    mockDeleteAll.mockRejectedValueOnce(new MeetCalApiError("bad meet", 400, ""));

    const result = await flushOutbox(USER, getToken);

    expect(mockPut).toHaveBeenCalledWith(TOKEN, "saved-after", expect.anything(), expect.anything());
    expect(result.remaining).toBe(0);
  });

  it("sends the latest body when the session is edited while a flush is running", async () => {
    await markSessionPut(USER, session("first"));
    await markSessionPut(USER, session("edited", { notes: "v1" }));
    let releaseFirst: () => void = () => {};
    mockPut.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseFirst = () => resolve({ session_id: "first", updated_at: 1 });
      }),
    );

    const flushing = flushOutbox(USER, getToken);
    await new Promise((r) => setTimeout(r, 0));
    await markSessionPut(USER, session("edited", { notes: "v2" }));
    releaseFirst();
    await flushing;

    const editedCalls = mockPut.mock.calls.filter(([, id]) => id === "edited");
    expect(editedCalls).toHaveLength(1);
    expect(itemAt(editedCalls, 0)[2]).toEqual(expect.objectContaining({ notes: "v2" }));
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("never sends a stale DELETE for a session re-saved during the flush", async () => {
    await markSessionPut(USER, session("slow"));
    await markSessionDelete(USER, "resaved", "Test Meet");
    let release: () => void = () => {};
    mockPut.mockImplementationOnce(
      () => new Promise((resolve) => {
        release = () => resolve({ session_id: "slow", updated_at: 1 });
      }),
    );

    const flushing = flushOutbox(USER, getToken);
    await new Promise((r) => setTimeout(r, 0));
    await markSessionPut(USER, session("resaved"));
    const joined = flushOutbox(USER, getToken);
    release();
    await Promise.all([flushing, joined]);

    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockPut).toHaveBeenCalledWith(TOKEN, "resaved", expect.anything(), expect.anything());
  });

  it("keeps an entry the network could not deliver and stops", async () => {
    await markSessionPut(USER, session("a"));
    await markSessionPut(USER, session("b"));
    mockPut.mockRejectedValueOnce(new Error("offline"));

    const result = await flushOutbox(USER, getToken);

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(result.remaining).toBe(2);
  });

  it("stops at the first 401 and keeps everything", async () => {
    await markSessionPut(USER, session("a"));
    await markSessionPut(USER, session("b"));
    mockPut.mockRejectedValueOnce(new MeetCalApiError("expired", 401, ""));

    const result = await flushOutbox(USER, getToken);

    expect(result.authExpired).toBe(true);
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(countPendingWrites(await readOutbox(USER))).toBe(2);
  });

  it("says in a dev build which token claims a 401 rejected", async () => {
    await markSessionPut(USER, session("a"));
    mockPut.mockRejectedValueOnce(new MeetCalApiError("expired", 401, ""));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    await flushOutbox(USER, getToken);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("API rejected the sign-in token (401)"),
      expect.objectContaining({ iss: undefined, azp: undefined, aud: undefined }),
    );
    warn.mockRestore();
  });

  it("sends nothing when the token is for a different user (account switched mid-flush)", async () => {
    await markSessionPut(USER, session("a", { meet: OTHER as never }));
    await markResetPending(USER, "Test Meet");

    const result = await flushOutbox(USER, async () => jwtFor("someone_else"));

    expect(mockPut).not.toHaveBeenCalled();
    expect(mockDeleteAll).not.toHaveBeenCalled();
    expect(result.remaining).toBe(2);
  });

  it("re-checks the token before every send, not once per flush", async () => {
    await markSessionPut(USER, session("a"));
    await markSessionPut(USER, session("b"));
    const tokens = [TOKEN, jwtFor("someone_else")];
    const result = await flushOutbox(USER, async () => tokens.shift() ?? null);

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(result.remaining).toBe(1);
  });

  it("sends nothing without a token", async () => {
    await markSessionPut(USER, session("a"));
    const result = await flushOutbox(USER, async () => null);
    expect(mockPut).not.toHaveBeenCalled();
    expect(result.remaining).toBe(1);
  });

  it("asks for no token and sends nothing for a deleted account", async () => {
    await markSessionPut(USER, session("a"));
    markAccountDeleted(USER);
    const token = jest.fn(getToken);

    await flushOutbox(USER, token);

    expect(token).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("sends nothing when the account is deleted while the token is fetched", async () => {
    await markSessionPut(USER, session("a"));

    await flushOutbox(USER, async () => {
      markAccountDeleted(USER);
      return TOKEN;
    });

    expect(mockPut).not.toHaveBeenCalled();
  });

  it("keeps the queue when a flush breaks on a token it cannot read", async () => {
    await markSessionPut(USER, session("a"));

    await expect(flushOutbox(USER, async () => 7 as never)).resolves.toMatchObject({ delivered: 0, remaining: 1 });
    await expect(flushOutbox(USER, getToken)).resolves.toMatchObject({ delivered: 1, remaining: 0 });
  });

  it("sends a meet's newer reset when it was queued while the older one was sent", async () => {
    await markResetPending(USER, "Test Meet");
    let newer = 0;
    mockDeleteAll.mockImplementationOnce(async () => {
      newer = await markResetPending(USER, "Test Meet");
      return { deleted_count: 0 };
    });

    await flushOutbox(USER, getToken);

    expect(mockDeleteAll).toHaveBeenCalledTimes(2);
    expect(mockDeleteAll).toHaveBeenLastCalledWith(TOKEN, "Test Meet", expect.objectContaining({ rev: newer }));
  });

  it("holds a meet's reset behind a reset-all the server could not take", async () => {
    await markResetPending(USER, null);
    await markResetPending(USER, OTHER);
    mockDeleteAll.mockRejectedValueOnce(new MeetCalApiError("down", 503, ""));

    const result = await flushOutbox(USER, getToken);

    expect(mockDeleteAll).toHaveBeenCalledTimes(1);
    expect(result.remaining).toBe(2);
  });

  it("sends the other sessions from before the outbox when the server refuses one", async () => {
    await adoptPreOutboxSessions(USER, true, [session("refused"), session("fine")]);
    mockPut.mockRejectedValueOnce(new MeetCalApiError("too long", 400, ""));

    expect(await flushOutbox(USER, getToken)).toMatchObject({ delivered: 1, remaining: 0 });

    expect(mockPut.mock.calls.map(([, id]) => id)).toEqual(["refused", "fine"]);
    expect((await readOutbox(USER)).sessions).toEqual({ refused: expect.objectContaining({ adopted: "refused" }) });
  });

  it("keeps an edit made after the queue was lost when the older copy is queued again", async () => {
    const rev = await markSessionPut(USER, session("a", { notes: "newer" }));

    await requeueLostSessions(USER, [session("a", { notes: "older" }), session("b")]);

    const { sessions } = await readOutbox(USER);
    expect(sessions.a).toMatchObject({ rev, session: { notes: "newer" } });
    expect(sessions.b).toMatchObject({ op: "put", adopted: "unsent" });
  });

  it("keeps a refused session from before the outbox on this device when the first write of that fails", async () => {
    await adoptPreOutboxSessions(USER, true, [session("old")]);
    mockPut.mockImplementationOnce(async () => {
      jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("io"));
      throw new MeetCalApiError("invalid", 400, "");
    });

    await flushOutbox(USER, getToken);

    expect((await readOutbox(USER)).sessions.old).toMatchObject({ adopted: "refused" });
  });

  describe("asked for again while it runs", () => {
    const flushDuringReads = (times: number) => {
      const getItem = jest.mocked(AsyncStorage.getItem);
      const read = getItem.getMockImplementation()!;
      let asked = 0;
      getItem.mockImplementation(async (key) => {
        await Promise.resolve();
        if (asked < times) {
          asked += 1;
          void flushOutbox(USER, getToken);
        }
        return read(key);
      });
      getItem.mockClear();
      return { reads: () => getItem.mock.calls.length, restore: () => getItem.mockImplementation(read) };
    };
    const READS_PER_PASS = 2;

    it("runs one more pass for one more request", async () => {
      const during = flushDuringReads(1);
      await flushOutbox(USER, getToken);
      during.restore();
      expect(during.reads()).toBe(2 * READS_PER_PASS);
    });

    it("stops after five passes however often it is asked", async () => {
      const during = flushDuringReads(100);
      await flushOutbox(USER, getToken);
      during.restore();
      expect(during.reads()).toBe(5 * READS_PER_PASS);
    });

    it("does not try again after the network failed", async () => {
      await markSessionPut(USER, session("a"));
      mockPut.mockImplementation(async () => {
        void flushOutbox(USER, getToken);
        throw new TypeError("Network request failed");
      });

      await flushOutbox(USER, getToken);

      expect(mockPut).toHaveBeenCalledTimes(1);
      mockPut.mockReset();
    });
  });
});
