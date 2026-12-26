import AsyncStorage from "@react-native-async-storage/async-storage";
import { resetServerClockForTests } from "@/lib/api/server-clock";
import { isClockCall } from "@/test-support/json-transport-stub";
import { setApiTransportForTests, TransportRequestError, type ApiCall } from "@/lib/api/transport";
import type { SavedSession } from "@/lib/saved-sessions-store";
import {
  countPendingWrites,
  flushOutbox,
  markResetPending,
  markSessionDelete,
  markSessionPut,
  readOutbox,
} from "@/lib/saved-sessions-outbox";
import { itemAt } from "@/test-support/checked-access";

jest.mock('expo-secure-store', () => jest.requireActual('@/test-support/chaos').createChaosSecureStore());

const USER = "user_1";

function jwtFor(sub: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub })}.sig`;
}
const TOKEN = jwtFor(USER);

const PUT_ARG_TYPES: Record<string, "string" | "number" | "string[]"> = {
  meet: "string",
  session_number: "number",
  platform: "string",
  weight_class: "string",
  start_time: "string",
  date: "string",
  notes: "string",
  athlete_names: "string[]",
  device: "string",
  rev: "number",
  ackThrough: "number",
};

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

function rejection(status: number, data: Record<string, unknown>): TransportRequestError {
  return new TransportRequestError(
    `mutation failed with ${status}`,
    status,
    JSON.stringify({ status, ...data }),
  );
}

let sent: ApiCall[] = [];
let respond: (call: ApiCall) => unknown = () => {
  throw rejection(500, { error: "unconfigured" });
};
let transport: jest.Mock<Promise<unknown>, [ApiCall]>;

beforeEach(async () => {
  sent = [];
  resetServerClockForTests();
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "info").mockImplementation(() => {});
  await AsyncStorage.clear();
  transport = jest.fn(async (call: ApiCall): Promise<unknown> => {
    if (isClockCall(call)) return Date.now();
    sent.push(call);
    return respond(call);
  });
  setApiTransportForTests(transport);
});

afterEach(() => {
  setApiTransportForTests(null);
  resetServerClockForTests();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function backendOk(call: ApiCall): unknown {
  switch (call.fn) {
    case "users:putSavedSession":
      return { session_id: call.args.sessionId, updated_at: 1717171717000 };
    case "users:deleteSavedSession":
      return { deleted: true };
    case "users:deleteSavedSessions":
      return { deleted_count: 2 };
    default:
      throw new Error(`unexpected call to ${call.fn}`);
  }
}

describe("outbox replay over the real API client", () => {
  it("retains the pending save when the response acknowledges a different session", async () => {
    await markSessionPut(USER, session("a"));
    respond = () => ({ session_id: "b", updated_at: 1 });
    expect(await flushOutbox(USER, async () => TOKEN)).toMatchObject({ delivered: 0, remaining: 1 });
    respond = backendOk;
    expect(await flushOutbox(USER, async () => TOKEN)).toMatchObject({ delivered: 1, remaining: 0 });
    expect(sent.map((call) => call.args.sessionId)).toEqual(["a", "a"]);
  });

  it("sends a reset, a delete and a put in rev order with the owner's token", async () => {
    const resetRev = await markResetPending(USER, "Other Meet");
    const deleteRev = await markSessionDelete(USER, "Test Meet-2-Red", "Test Meet");
    const putRev = await markSessionPut(
      USER,
      session("Test Meet/Finals-1-Red", { notes: "bring chalk", athleteNames: ["Athlete A"] }),
    );
    respond = backendOk;

    const result = await flushOutbox(USER, async () => TOKEN);

    expect(sent.map((call) => [call.kind, call.fn])).toEqual([
      ["mutation", "users:deleteSavedSessions"],
      ["mutation", "users:deleteSavedSession"],
      ["mutation", "users:putSavedSession"],
    ]);
    const { device } = await readOutbox(USER);
    expect(device).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(itemAt(sent, 0).args).toEqual({ meet: "Other Meet", device, ackThrough: resetRev - 1, rev: resetRev });
    expect(itemAt(sent, 1).args).toEqual({ sessionId: "Test Meet-2-Red", device, ackThrough: resetRev - 1, rev: deleteRev });
    expect(itemAt(sent, 2).args).toMatchObject({ device, ackThrough: resetRev - 1, rev: putRev });
    expect(itemAt(sent, 2).args.sessionId).toBe("Test Meet/Finals-1-Red");
    expect(sent.every((call) => call.token === TOKEN)).toBe(true);

    const { sessionId: _id, ...putArgs } = itemAt(sent, 2).args;
    const violations = Object.entries(putArgs)
      .filter(([, value]) => value !== undefined)
      .filter(([key, value]) => {
        const type = PUT_ARG_TYPES[key];
        if (type === "string[]") {
          return !(Array.isArray(value) && value.every((name) => typeof name === "string"));
        }
        return typeof value !== type;
      })
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    expect(violations).toEqual([]);
    expect(putArgs).toMatchObject({
      meet: "Test Meet",
      session_number: 1,
      platform: "Red",
      date: "2099-06-20",
      notes: "bring chalk",
      athlete_names: ["Athlete A"],
    });

    expect(result).toMatchObject({ delivered: 3, remaining: 0, authExpired: false });
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("keeps every write queued and sends nothing when Clerk getToken() throws", async () => {
    await markSessionPut(USER, session("a"));
    await markSessionDelete(USER, "b", "Test Meet");
    respond = backendOk;

    const result = await flushOutbox(USER, async () => {
      throw new Error("clerk: network request failed");
    });

    expect(sent).toEqual([]);
    expect(transport).not.toHaveBeenCalled();
    expect(result).toMatchObject({ delivered: 0, remaining: 2, authExpired: false });
    expect(Object.keys((await readOutbox(USER)).sessions).sort()).toEqual(["a", "b"]);
  });

  it("flags an expired session on 401 and keeps the write", async () => {
    await markSessionPut(USER, session("a"));
    respond = () => {
      throw rejection(401, { error: "unauthorized" });
    };

    const result = await flushOutbox(USER, async () => TOKEN);

    expect(result.authExpired).toBe(true);
    expect((await readOutbox(USER)).sessions.a).toMatchObject({ op: "put" });
  });

  it("retries after the client's own timeout instead of dropping it", async () => {
    jest.useFakeTimers();
    await markSessionPut(USER, session("a"));
    respond = () => new Promise(() => {});

    const flushing = flushOutbox(USER, async () => TOKEN);
    await jest.advanceTimersByTimeAsync(10_000);
    const result = await flushing;

    expect(sent.map((call) => call.fn)).toEqual(["users:putSavedSession"]);
    expect(result.rejected.size).toBe(0);
    expect(result.remaining).toBe(1);
    expect((await readOutbox(USER)).sessions.a).toMatchObject({ op: "put" });
  });

  it("drops a PUT the server refuses with 400 and reports its rev", async () => {
    const rev = await markSessionPut(USER, session("a", { notes: "x".repeat(5000) }));
    respond = () => {
      throw rejection(400, { error: "notes too long", max: 2000 });
    };

    const result = await flushOutbox(USER, async () => TOKEN);

    expect(result.rejected.get("a")).toBe(rev);
    expect(countPendingWrites(await readOutbox(USER))).toBe(0);
  });

  it("treats a 404 on a single delete as already done", async () => {
    await markSessionDelete(USER, "gone", "Test Meet");
    respond = () => {
      throw rejection(404, { error: "not found" });
    };

    const result = await flushOutbox(USER, async () => TOKEN);

    expect(sent.map((call) => [call.fn, call.args])).toEqual([
      ["users:deleteSavedSession", { sessionId: "gone", device: expect.any(String), rev: expect.any(Number), ackThrough: expect.any(Number) }],
    ]);
    expect(result).toMatchObject({ delivered: 1, remaining: 0 });
  });

  it("keeps a delete queued when the acknowledgement is not the backend's shape", async () => {
    await markSessionDelete(USER, "a", "Test Meet");
    await markResetPending(USER, "Other Meet");
    respond = () => ({});

    const result = await flushOutbox(USER, async () => TOKEN);

    expect(result.delivered).toBe(0);
    expect(result.rejected.size).toBe(0);
    const outbox = await readOutbox(USER);
    expect(outbox.sessions.a).toMatchObject({ op: "delete" });
    expect(outbox.resets["Other Meet"]).toBeDefined();
  });
});
