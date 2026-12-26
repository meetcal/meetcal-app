import * as Effect from "effect/Effect";

import { createMutableResource, type ResourceCacheEntry, type TaggedFresh } from "@/lib/data/mutable-resource";
import { createPromisedResource, type PromisedConfig } from "@/test-support/promised-resource";
import { promised } from "@/lib/effects";

type Rows = { rows: number[] };
type Tagged = Extract<PromisedConfig<Rows, []>["source"], { kind: "tagged" }>;

const KEY = "rows";
const disk = new Error("disk");
const cached: ResourceCacheEntry<Rows> = { data: { rows: [1] }, lastUpdatedAt: 10, tag: '"v1"' };
const UNCHANGED: TaggedFresh<Rows> = { status: "unchanged" };

function resourceOf({ answer = UNCHANGED, persist = async () => null, ...config }: Partial<PromisedConfig<Rows, []>> & {
  answer?: TaggedFresh<Rows>;
  persist?: Tagged["persist"];
}) {
  return createPromisedResource<Rows, []>({
    getKey: () => KEY,
    loadCached: async () => cached,
    source: { kind: "tagged", fetch: async () => answer, persist },
    ...config,
  });
}

let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

const loggedError = (): unknown => warn.mock.calls[0]?.[1].error;

describe("a revalidation whose storage fails", () => {
  it("returns and logs the error storage threw when fresh data cannot be stored", async () => {
    const resource = resourceOf({
      answer: { status: "fresh", data: { rows: [2] }, tag: '"v2"' },
      persist: () => Promise.reject(disk),
    });
    const result = await promised(resource.revalidate());
    expect(result).toMatchObject({ stored: false, changed: true, data: { rows: [2] } });
    expect(result.storeError).toBe(disk);
    expect(loggedError()).toBe(disk);
  });

  it("serves fresh data when a bug in the code that stores it throws", async () => {
    const bug = new TypeError("not a function");
    const resource = createMutableResource<Rows, []>({
      getKey: () => KEY,
      loadCached: () => Effect.succeed(null),
      source: {
        kind: "plain",
        fetch: () => Effect.succeed({ rows: [2] }),
        persist: () => Effect.sync(() => { throw bug; }),
      },
    });
    await expect(promised(resource.revalidate())).resolves.toMatchObject({ stored: false, data: { rows: [2] }, storeError: bug });
  });

  it("still counts the data as stored when only its new tag cannot be recorded", async () => {
    const resource = resourceOf({
      answer: { status: "fresh", data: { rows: [1] }, tag: '"v2"' },
      persist: () => Promise.reject(disk),
    });
    await expect(promised(resource.revalidate())).resolves.toMatchObject({ stored: true, changed: false, tag: '"v2"' });
    expect(loggedError()).toBe(disk);
  });

  it("serves data shown on the screen as not stored when the missing copy cannot be written back", async () => {
    const resource = resourceOf({ loadCached: async () => null, persist: () => Promise.reject(disk) });
    const result = await promised(resource.revalidateShown(cached));
    expect(result).toMatchObject({ stored: false, data: cached.data });
    expect(result.storeError).toBe(disk);
  });

  it("does not write the shown data back when it cannot tell whether a copy is stored", async () => {
    const persist = jest.fn(async () => null);
    const resource = resourceOf({ loadCached: () => Promise.reject(disk), persist });
    await expect(promised(resource.revalidateShown(cached))).resolves.toMatchObject({ stored: true });
    expect(persist).not.toHaveBeenCalled();
  });

  it("keeps an unchanged answer when recording that it is current fails, and logs why", async () => {
    const markVerified = jest.fn(() => Promise.reject(disk));
    await expect(promised(resourceOf({ markVerified }).revalidate())).resolves.toMatchObject({ changed: false, data: cached.data });
    expect(markVerified).toHaveBeenCalledTimes(1);
    expect(loggedError()).toBe(disk);
  });
});

describe("publishing a result", () => {
  it("rejects a published answer with the error storage threw when the stored copy cannot be read", async () => {
    const resource = resourceOf({ loadCached: () => Promise.reject(disk) });
    await expect(promised(resource.publishFresh({ rows: [2] }))).rejects.toBe(disk);
  });

  it("tells no subscriber about data that is not publishable", async () => {
    const listener = jest.fn();
    const resource = resourceOf({ isPublishable: ({ rows }) => rows.length > 1 });
    resource.subscribe(KEY, listener);
    await promised(resource.revalidate());
    expect(listener).not.toHaveBeenCalled();
  });

  it("tells every subscriber, even after one of them throws", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const second = jest.fn();
    const resource = resourceOf({});
    resource.subscribe(KEY, () => {
      throw disk;
    });
    resource.subscribe(KEY, second);
    await promised(resource.revalidate());
    expect(second).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("Resource subscriber failed", { key: KEY, error: disk });
  });
});
