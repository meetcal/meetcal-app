import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import * as writeChain from "@/lib/data/write-chain";
import { attempting } from "@/lib/effects";
import { promised } from "@/test-support/promising";
import { deferred, flushEffects } from "@/test-support/async";

const promisedTurns = (chain: writeChain.WriteChain) => <T>(task: () => Promise<T>) => promised(writeChain.inTurn(chain, attempting(task)));

const createWriteChain = () => promisedTurns(writeChain.createWriteChain());

const createKeyedWriteChain = () => {
  const chainOf = writeChain.createKeyedWriteChain();
  return <T>(key: string, task: () => Promise<T>) => promisedTurns(chainOf(key))(task);
};

describe("createWriteChain", () => {
  it("runs each task only after the previous one settled", async () => {
    const chain = createWriteChain();
    let value = 0;
    const order: string[] = [];
    const increment = (label: string) =>
      chain(async () => {
        const read = value;
        order.push(`${label}:start`);
        await new Promise((resolve) => setTimeout(resolve, 0));
        value = read + 1;
        order.push(`${label}:end`);
        return value;
      });

    const results = await Promise.all([increment("a"), increment("b"), increment("c")]);

    expect(value).toBe(3);
    expect(results).toEqual([1, 2, 3]);
    expect(order).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
  });

  it("rejects only the failed task's caller and keeps the chain going", async () => {
    const chain = createWriteChain();
    const failed = chain(async () => {
      throw new Error("disk full");
    });
    const next = chain(async () => "written");

    await expect(failed).rejects.toThrow("disk full");
    await expect(next).resolves.toBe("written");
  });

  it("keeps separate chains independent", async () => {
    const first = createWriteChain();
    const second = createWriteChain();
    let release!: () => void;
    const blocked = first(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    await expect(second(async () => "not blocked")).resolves.toBe("not blocked");
    release();
    await blocked;
  });
});

describe("inTurn", () => {
  it("finishes a turn whose caller stopped waiting before it starts the next one", async () => {
    const chain = writeChain.createWriteChain();
    const written = deferred<void>();
    const order: string[] = [];
    const work = Effect.promise(() => written.promise).pipe(Effect.andThen(Effect.sync(() => order.push("first"))));
    const caller = Effect.runFork(writeChain.inTurn(chain, work));
    const next = Effect.runPromise(writeChain.inTurn(chain, Effect.sync(() => order.push("next"))));

    await Effect.runPromise(Fiber.interrupt(caller));
    await flushEffects();
    expect(order).toEqual([]);

    written.resolve();
    await next;
    expect(order).toEqual(["first", "next"]);
  });

  it("still takes the turn of a caller that stopped waiting before its turn came", async () => {
    const chain = writeChain.createWriteChain();
    const written = deferred<void>();
    const order: string[] = [];
    const first = Effect.runPromise(writeChain.inTurn(chain, Effect.promise(() => written.promise)));
    const caller = Effect.runFork(writeChain.inTurn(chain, Effect.sync(() => order.push("left"))));
    const last = Effect.runPromise(writeChain.inTurn(chain, Effect.sync(() => order.push("last"))));

    await Effect.runPromise(Fiber.interrupt(caller));
    written.resolve();
    await Promise.all([first, last]);
    expect(order).toEqual(["left", "last"]);
  });
});

describe("the order of a caller and the next turn", () => {
  it.each([
    ["succeeds", Effect.void],
    ["fails", Effect.fail("disk full")],
  ])("lets the caller go on before the next turn starts when its work %s", async (_name, ending) => {
    const chain = writeChain.createWriteChain();
    const written = deferred<void>();
    const order: string[] = [];
    const caller = writeChain.inTurn(chain, Effect.promise(() => written.promise).pipe(Effect.andThen(ending))).pipe(
      Effect.exit,
      Effect.andThen(Effect.sync(() => order.push("caller"))),
    );
    const first = Effect.runPromise(caller);
    const next = Effect.runPromise(writeChain.inTurn(chain, Effect.sync(() => order.push("next turn"))));

    written.resolve();
    await Promise.all([first, next]);
    expect(order).toEqual(["caller", "next turn"]);
  });

  it("gets through thousands of waiting turns that never pause", async () => {
    const chain = writeChain.createWriteChain();
    const written = deferred<void>();
    let turns = 0;
    const first = Effect.runPromise(writeChain.inTurn(chain, Effect.promise(() => written.promise)));
    const waiting = Array.from({ length: 5_000 }, () =>
      Effect.runPromise(writeChain.inTurn(chain, Effect.sync(() => (turns += 1)))),
    );
    written.resolve();
    await Promise.all([first, ...waiting]);
    expect(turns).toBe(5_000);
  });
});

describe("createKeyedWriteChain", () => {
  it("runs one key's tasks in order while other keys go ahead", async () => {
    const chain = createKeyedWriteChain();
    const order: string[] = [];
    let release!: () => void;
    const clear = chain("Meet A", async () => {
      order.push("clear:start");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push("clear:end");
    });
    const save = chain("Meet A", async () => {
      order.push("save");
    });

    await chain("Meet B", async () => {
      order.push("other meet");
    });
    expect(order).toEqual(["clear:start", "other meet"]);

    release();
    await Promise.all([clear, save]);
    expect(order).toEqual(["clear:start", "other meet", "clear:end", "save"]);
  });

  it("rejects only the failed task's caller and keeps the key's chain going", async () => {
    const chain = createKeyedWriteChain();
    const failed = chain("Meet A", async () => {
      throw new Error("disk full");
    });
    const next = chain("Meet A", async () => "written");

    await expect(failed).rejects.toThrow("disk full");
    await expect(next).resolves.toBe("written");
  });
});
