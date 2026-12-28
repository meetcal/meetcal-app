import { createPromisedResource } from "@/test-support/promised-resource";
import { promised } from "@/test-support/promising";

describe("createMutableResource", () => {
  it("persists fresh data when it differs from cached data", async () => {
    const persist = jest.fn(async (data: { value: number }) => ({
      data,
      lastUpdatedAt: 20,
    }));
    const resource = createPromisedResource({
      getKey: () => "resource",
      loadCached: async () => ({
        data: { value: 1 },
        lastUpdatedAt: 10,
      }),
      source: {
        kind: "plain",
        fetch: async () => ({ value: 2 }),
        persist,
      },
    });

    const result = await promised(resource.revalidate());

    expect(result.changed).toBe(true);
    expect(result.data).toEqual({ value: 2 });
    expect(persist).toHaveBeenCalledWith({ value: 2 });
  });

  it("does not persist unchanged fresh data", async () => {
    const persist = jest.fn();
    const resource = createPromisedResource({
      getKey: () => "resource",
      loadCached: async () => ({
        data: { value: 1 },
        lastUpdatedAt: 10,
      }),
      source: {
        kind: "plain",
        fetch: async () => ({ value: 1 }),
        persist,
      },
    });

    const result = await promised(resource.revalidate());

    expect(result.changed).toBe(false);
    expect(result.data).toEqual({ value: 1 });
    expect(persist).not.toHaveBeenCalled();
  });

  it("serves the fresh data when the cache write fails", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const diskFull = new Error("SQLITE_FULL");
    const resource = createPromisedResource({
      getKey: () => "unpersistable",
      loadCached: async () => ({ data: { value: 1 }, lastUpdatedAt: 10 }),
      source: {
        kind: "plain",
        fetch: async () => ({ value: 2 }),
        persist: async () => {
          throw diskFull;
        },
      },
    });

    const result = await promised(resource.revalidate());

    expect(result).toMatchObject({ stored: false, storeError: diskFull });

    expect(result.data).toEqual({ value: 2 });
    expect(result.changed).toBe(true);
    expect(result.lastUpdatedAt).toBe(10);
    expect(warn).toHaveBeenCalledWith(
      "Failed to persist fresh resource data; serving it uncached",
      expect.objectContaining({ key: "unpersistable" }),
    );
    warn.mockRestore();
  });

  it("keeps the cached data, unpersisted, when keepCached says so", async () => {
    const persist = jest.fn();
    const resource = createPromisedResource<number[], []>({
      getKey: () => "keep-cached",
      loadCached: async () => ({ data: [1, 2], lastUpdatedAt: 10 }),
      source: {
        kind: "plain",
        fetch: async () => [],
        persist,
      },
      keepCached: (_cached, fresh) => fresh.length === 0,
    });

    const result = await promised(resource.revalidate());

    expect(result).toEqual({ data: [1, 2], changed: false, lastUpdatedAt: 10, source: "network", tag: null, refusedFresh: true });
    expect(persist).not.toHaveBeenCalled();
  });

  it("takes the fresh data when there is no cache, whatever keepCached says", async () => {
    const persist = jest.fn(async (data: number[]) => ({ data, lastUpdatedAt: 20 }));
    const resource = createPromisedResource<number[], []>({
      getKey: () => "keep-cached-empty",
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch: async () => [],
        persist,
      },
      keepCached: () => true,
    });

    const result = await promised(resource.revalidate());

    expect(result.data).toEqual([]);
    expect(result.changed).toBe(true);
  });

  describe("data that arrived by another route", () => {
    function resourceHolding(cached: { value: number }) {
      const persist = jest.fn(async (_data: { value: number }) => null);
      const markVerified = jest.fn(async (_key: string) => undefined);
      const resource = createPromisedResource<{ value: number }, [string]>({
        getKey: (key) => key,
        loadCached: async () => ({ data: cached, lastUpdatedAt: 10 }),
        source: { kind: "plain", fetch: async () => cached, persist },
        markVerified,
      });
      const listener = jest.fn();
      resource.subscribe("key", listener);
      return { resource, persist, markVerified, listener };
    }

    it("is stored and handed to every subscriber when it changed", async () => {
      const { resource, persist, markVerified, listener } = resourceHolding({ value: 1 });

      await expect(promised(resource.publishFresh({ value: 2 }, "key"))).resolves.toMatchObject({ changed: true, stored: true });

      expect(persist).toHaveBeenCalledWith({ value: 2 }, "key");
      expect(markVerified).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ data: { value: 2 }, changed: true }));
    });

    it("only marks the stored copy current when it is the same", async () => {
      const { resource, persist, markVerified } = resourceHolding({ value: 1 });

      await expect(promised(resource.publishFresh({ value: 1 }, "key"))).resolves.toMatchObject({ changed: false });

      expect(persist).not.toHaveBeenCalled();
      expect(markVerified).toHaveBeenCalledWith("key");
    });

    it("still answers when the mark cannot be written", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      const { resource, markVerified } = resourceHolding({ value: 1 });
      markVerified.mockRejectedValueOnce(new Error("SQLITE_FULL"));
      await expect(promised(resource.revalidate("key"))).resolves.toMatchObject({ changed: false, data: { value: 1 } });
      warn.mockRestore();
    });
  });

  it("dedupes concurrent revalidations by resource key", async () => {
    const fetch = jest.fn(
      async () =>
        await new Promise<{ value: number }>((resolve) =>
          setTimeout(() => resolve({ value: 3 }), 0),
        ),
    );
    const resource = createPromisedResource({
      getKey: () => "resource",
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch,
        persist: async (data) => ({
          data,
          lastUpdatedAt: 30,
        }),
      },
    });

    const [first, second] = await Promise.all([
      promised(resource.revalidate()),
      promised(resource.revalidate()),
    ]);

    expect(first.data).toEqual({ value: 3 });
    expect(second.data).toEqual({ value: 3 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

