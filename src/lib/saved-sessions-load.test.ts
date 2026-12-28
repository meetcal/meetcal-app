import * as Effect from "effect/Effect";

import {
  createLoadChain as createEffectLoadChain,
  createRefreshThrottle,
  savedSessionsLoadKey,
  sessionsFromApi,
} from "@/lib/saved-sessions-load";
import { itemAt } from '@/test-support/checked-access';
import { deferred } from "@/test-support/async";

describe("sessionsFromApi", () => {
  it("maps API rows and defaults nullable fields", () => {
    expect(
      sessionsFromApi([
        {
          session_id: "Meet-1-Red",
          meet: "Meet",
          session_number: 1,
          platform: "Red",
          weight_class: null,
          start_time: null,
          date: null,
          notes: null,
          athlete_names: ["A"],
        } as never,
      ]),
    ).toEqual([
      {
        id: "Meet-1-Red",
        meet: "Meet",
        sessionNumber: 1,
        platform: "Red",
        weightClass: "",
        startTime: "",
        weighInTime: "",
        date: "",
        notes: undefined,
        athleteNames: ["A"],
      },
    ]);
  });
});

describe("sessionsFromApi duplicates (#319)", () => {
  const row = (notes: string, updatedAt: number) =>
    ({
      session_id: "Meet-1-Red",
      meet: "Meet",
      session_number: 1,
      platform: "Red",
      weight_class: null,
      start_time: null,
      date: null,
      notes,
      athlete_names: [],
      updated_at: updatedAt,
    }) as never;

  it("keeps the newest row of a session an older backend lists twice, oldest first", () => {
    const sessions = sessionsFromApi([row("old", 1), row("new", 2)]);
    expect(sessions).toHaveLength(1);
    expect(itemAt(sessions, 0).notes).toBe("new");
  });
});

describe("savedSessionsLoadKey", () => {
  it("distinguishes the user and whether Clerk verified them", () => {
    expect(savedSessionsLoadKey("u", true)).toBe("u:verified");
    expect(savedSessionsLoadKey("u", false)).toBe("u:cached");
    expect(savedSessionsLoadKey(null, false)).toBe(":cached");
  });
});

function createLoadChain() {
  const chain = createEffectLoadChain();
  return {
    isRunning: chain.isRunning,
    run: (key: string, task: () => Promise<void>, options?: { fresh?: boolean }) =>
      Effect.runPromise(chain.run(key, Effect.promise(task), options)),
  };
}

describe("createLoadChain", () => {
  it("shares a running task with callers for the same key", async () => {
    const chain = createLoadChain();
    const gate = deferred();
    const task = jest.fn(() => gate.promise);
    const first = chain.run("a", task);
    const second = chain.run("a", task);
    gate.resolve();
    await Promise.all([first, second]);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("runs a fresh task for the same key after the running one, not sharing it", async () => {
    const chain = createLoadChain();
    const gate = deferred();
    const log: string[] = [];
    const first = chain.run("a", async () => {
      await gate.promise;
      log.push("first");
    });
    const fresh = chain.run("a", async () => {
      log.push("fresh");
    }, { fresh: true });
    gate.resolve();
    await Promise.all([first, fresh]);
    expect(log).toEqual(["first", "fresh"]);
  });

  it("runs one fresh task for every request made before it starts", async () => {
    const chain = createLoadChain();
    const gate = deferred();
    const fresh = jest.fn(async () => {});
    const running = chain.run("a", () => gate.promise);
    const queued = [1, 2, 3].map(() => chain.run("a", fresh, { fresh: true }));
    gate.resolve();
    await Promise.all([running, ...queued]);
    expect(fresh).toHaveBeenCalledTimes(1);
    await chain.run("a", fresh, { fresh: true });
    expect(fresh).toHaveBeenCalledTimes(2);
  });

  it("runs the last request last, even when its key was already waiting", async () => {
    const chain = createLoadChain();
    const gate = deferred();
    const log: string[] = [];
    const logged = (name: string) => async () => { log.push(name); };
    const running = chain.run("a", () => gate.promise);
    const queued = ["b", "c", "b"].map((key) => chain.run(key, logged(key)));
    gate.resolve();
    await Promise.all([running, ...queued]);
    expect(log).toEqual(["c", "b"]);
  });

  it("queues a new key behind the running task, even one that fails", async () => {
    const chain = createLoadChain();
    const gate = deferred();
    const log: string[] = [];
    const first = chain.run("a", async () => {
      await gate.promise;
      log.push("a");
      throw new Error("a failed");
    });
    const second = chain.run("b", async () => {
      log.push("b");
    });
    gate.resolve();
    await expect(first).rejects.toThrow("a failed");
    await second;
    expect(log).toEqual(["a", "b"]);
  });
});

describe("createLoadChain while a load ends", () => {
  it("runs a load asked for by the one that just ended, once, and is idle after it", async () => {
    const chain = createEffectLoadChain();
    const again = jest.fn();
    await Effect.runPromise(
      chain.run("a", Effect.promise(async () => {})).pipe(Effect.andThen(chain.run("a", Effect.sync(again)))),
    );
    expect(again).toHaveBeenCalledTimes(1);
    expect(chain.isRunning()).toBe(false);
  });

  it("says it is running until the last waiting load ends", async () => {
    const chain = createLoadChain();
    const first = deferred();
    const second = deferred();
    expect(chain.isRunning()).toBe(false);
    const running = chain.run("a", () => first.promise);
    const waiting = chain.run("b", () => second.promise);
    first.resolve();
    await running;
    expect(chain.isRunning()).toBe(true);
    second.resolve();
    await waiting;
    expect(chain.isRunning()).toBe(false);
  });
});

describe("createRefreshThrottle", () => {
  it("allows a refresh before any load and once the interval has passed since the last", () => {
    let now = 1_000_000;
    const throttle = createRefreshThrottle(60_000, () => now);
    expect(throttle.shouldRun()).toBe(true);
    throttle.markRun();
    now += 59_999;
    expect(throttle.shouldRun()).toBe(false);
    now += 1;
    expect(throttle.shouldRun()).toBe(true);
  });

  it("treats a clock set back since the last load as old", () => {
    let now = 1_000_000;
    const throttle = createRefreshThrottle(60_000, () => now);
    throttle.markRun();
    now -= 1;
    expect(throttle.shouldRun()).toBe(true);
  });
});
