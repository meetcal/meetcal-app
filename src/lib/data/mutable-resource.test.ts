import { createMutableResource } from "@/lib/data/mutable-resource";

describe("createMutableResource", () => {
  it("persists fresh data when it differs from cached data", async () => {
    const persist = jest.fn(async (data: { value: number }) => ({
      data,
      lastUpdatedAt: 20,
    }));
    const resource = createMutableResource({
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

    const result = await resource.revalidate();

    expect(result.changed).toBe(true);
    expect(result.data).toEqual({ value: 2 });
    expect(persist).toHaveBeenCalledWith({ value: 2 });
  });

  it("does not persist unchanged fresh data", async () => {
    const persist = jest.fn();
    const resource = createMutableResource({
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

    const result = await resource.revalidate();

    expect(result.changed).toBe(false);
    expect(result.data).toEqual({ value: 1 });
    expect(persist).not.toHaveBeenCalled();
  });

  it("serves the fresh data when the cache write fails", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const resource = createMutableResource({
      getKey: () => "unpersistable",
      loadCached: async () => ({ data: { value: 1 }, lastUpdatedAt: 10 }),
      source: {
        kind: "plain",
        fetch: async () => ({ value: 2 }),
        persist: async () => {
          throw new Error("SQLITE_FULL");
        },
      },
    });

    const result = await resource.revalidate();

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
    const resource = createMutableResource<number[], []>({
      getKey: () => "keep-cached",
      loadCached: async () => ({ data: [1, 2], lastUpdatedAt: 10 }),
      source: {
        kind: "plain",
        fetch: async () => [],
        persist,
      },
      keepCached: (_cached, fresh) => fresh.length === 0,
    });

    const result = await resource.revalidate();

    expect(result).toEqual({ data: [1, 2], changed: false, lastUpdatedAt: 10, source: "network", tag: null });
    expect(persist).not.toHaveBeenCalled();
  });

  it("takes the fresh data when there is no cache, whatever keepCached says", async () => {
    const persist = jest.fn(async (data: number[]) => ({ data, lastUpdatedAt: 20 }));
    const resource = createMutableResource<number[], []>({
      getKey: () => "keep-cached-empty",
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch: async () => [],
        persist,
      },
      keepCached: () => true,
    });

    const result = await resource.revalidate();

    expect(result.data).toEqual([]);
    expect(result.changed).toBe(true);
  });

  it("dedupes concurrent revalidations by resource key", async () => {
    const fetch = jest.fn(
      async () =>
        await new Promise<{ value: number }>((resolve) =>
          setTimeout(() => resolve({ value: 3 }), 0),
        ),
    );
    const resource = createMutableResource({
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
      resource.revalidate(),
      resource.revalidate(),
    ]);

    expect(first.data).toEqual({ value: 3 });
    expect(second.data).toEqual({ value: 3 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

