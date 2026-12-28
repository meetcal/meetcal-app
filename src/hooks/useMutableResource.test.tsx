import React from "react";
import { act, create } from "react-test-renderer";
import { useMutableResource } from "@/hooks/useMutableResource";
import { ResourceCacheEntry } from "@/lib/data/mutable-resource";
import { createPromisedResource } from "@/test-support/promised-resource";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects } from "@/test-support/async";
import { promised } from "@/test-support/promising";

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

type Row = { id: string };

describe("useMutableResource", () => {
  let captured: ReturnType<typeof useMutableResource<Row[], [string]>> | null =
    null;

  function harness(
    resource: ReturnType<typeof createPromisedResource<Row[], [string]>>,
    initialParam: string | null,
  ) {
    function Harness({ param }: { param: string | null }) {
      captured = useMutableResource({
        resource,
        params: param === null ? null : [param],
        initialData: [],
      });
      return null;
    }
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Harness param={initialParam} />);
    });
    return {
      tree,
      update: (param: string | null) =>
        act(() => {
          tree.update(<Harness param={param} />);
        }),
    };
  }

  beforeEach(() => {
    captured = null;
  });

  it("compares a refresh with what is on screen and keeps its identity when unchanged", async () => {
    const persist = jest.fn(async () => null);
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `identity:${param}`,
      loadCached: async () => ({ data: [{ id: "same" }], lastUpdatedAt: 1 }),
      source: { kind: "plain", fetch: async () => [{ id: "same" }], persist },
    });
    harness(resource, "a");
    await flushEffects();
    await flushEffects();
    const shown = captured!.data;

    await act(async () => {
      await promised(captured!.refreshed);
    });

    expect(captured!.data).toBe(shown);
    expect(persist).not.toHaveBeenCalled();
  });

  describe("when Clear Cache removed the stored copy under a mounted screen", () => {
    type StoredRows = ResourceCacheEntry<Row[]> | null;
    const rows = [{ id: "same" }];

    function resourceOverDisk(kind: "plain" | "tagged") {
      const disk: { entry: StoredRows } = { entry: { data: rows, lastUpdatedAt: 1, tag: kind === "tagged" ? '"v1"' : null } };
      const persist = jest.fn(async (data: Row[], tag: string | null) => (disk.entry = { data, lastUpdatedAt: 2, tag }));
      const resource = createPromisedResource<Row[], [string]>({
        getKey: (param) => `cleared-${kind}:${param}`,
        loadCached: async () => disk.entry,
        source:
          kind === "plain"
            ? { kind, fetch: async () => [...rows], persist: (data) => persist(data, null) }
            : {
                kind,
                fetch: async (knownTag) =>
                  knownTag === '"v1"' ? { status: "unchanged" } : { status: "fresh", data: [...rows], tag: '"v1"' },
                persist: (data, tag) => persist(data, tag),
              },
      });
      return { disk, persist, resource };
    }

    async function showThenClear(kind: "plain" | "tagged") {
      const over = resourceOverDisk(kind);
      harness(over.resource, "a");
      await flushEffects();
      await flushEffects();
      over.disk.entry = null;
      return { ...over, shown: captured!.data };
    }

    it.each(["plain", "tagged"] as const)("a refresh that finds nothing new writes a %s resource back once", async (kind) => {
      const { disk, persist, shown } = await showThenClear(kind);

      await act(async () => {
        await promised(captured!.refreshed);
      });
      expect(disk.entry).toEqual({ data: rows, lastUpdatedAt: 2, tag: kind === "tagged" ? '"v1"' : null });
      expect(captured!.data).toBe(shown);

      await act(async () => {
        await promised(captured!.refreshed);
      });
      expect(persist).toHaveBeenCalledTimes(1);
    });

    it("tries again on the next refresh when that write fails", async () => {
      jest.spyOn(console, "warn").mockImplementation(() => {});
      const { disk, persist } = await showThenClear("tagged");
      persist.mockRejectedValueOnce(new Error("SQLITE_FULL"));

      await act(async () => {
        await promised(captured!.refreshed);
      });
      expect(disk.entry).toBeNull();
      await act(async () => {
        await promised(captured!.refreshed);
      });

      expect(disk.entry).toMatchObject({ data: rows, tag: '"v1"' });
      jest.restoreAllMocks();
    });
  });

  it("writes an answer again after its earlier write failed", async () => {
    const persist = jest
      .fn<Promise<ResourceCacheEntry<Row[]>>, [Row[]]>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockImplementation(async (data) => ({ data, lastUpdatedAt: 3 }));
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `stored-again:${param}`,
      loadCached: async () => ({ data: [{ id: "old" }], lastUpdatedAt: 1 }),
      source: {
        kind: "plain",
        fetch: async () => [{ id: "new" }],
        persist: (data) => persist(data),
      },
    });
    harness(resource, "a");
    await flushEffects();
    await flushEffects();
    expect(captured!.data).toEqual([{ id: "new" }]);
    expect(persist).toHaveBeenCalledTimes(1);

    await act(async () => {
      await promised(captured!.refreshed);
    });

    expect(persist).toHaveBeenCalledTimes(2);
    jest.restoreAllMocks();
  });

  it("writes an answer again after a published revalidate could not store it", async () => {
    const persist = jest
      .fn<Promise<ResourceCacheEntry<Row[]>>, [Row[]]>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockImplementation(async (data) => ({ data, lastUpdatedAt: 3 }));
    const fetch = jest
      .fn<Promise<Row[]>, [string]>()
      .mockResolvedValueOnce([{ id: "old" }])
      .mockResolvedValue([{ id: "new" }]);
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `published-unstored:${param}`,
      loadCached: async () => ({ data: [{ id: "old" }], lastUpdatedAt: 1 }),
      source: {
        kind: "plain",
        fetch: (param) => fetch(param),
        persist: (data) => persist(data),
      },
    });
    harness(resource, "a");
    await flushEffects();
    await flushEffects();
    expect(persist).not.toHaveBeenCalled();

    const current = captured!.currentNetworkData;
    await act(async () => {
      await promised(resource.revalidate("a"));
    });
    expect(current()).toEqual([{ id: "new" }]);
    expect(captured!.data).toEqual([{ id: "new" }]);
    expect(persist).toHaveBeenCalledTimes(1);

    await act(async () => {
      await promised(captured!.refreshed);
    });

    expect(persist).toHaveBeenCalledTimes(2);
    jest.restoreAllMocks();
  });

  it("retains the source of the last usable data when an empty refresh is refused", async () => {
    let fresh: Row[] = [];
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `refused:${param}`,
      loadCached: async () => ({ data: [{ id: "old" }], lastUpdatedAt: 1 }),
      source: { kind: "plain", fetch: async () => fresh, persist: async () => null },
      keepCached: (_, next) => next.length === 0,
    });
    const { tree } = harness(resource, "a");
    await flushEffects();
    const current = captured!.currentNetworkData;
    expect(captured!.source).toBe("cache");
    expect(current()).toBeNull();

    fresh = [{ id: "new" }];
    await act(async () => { await promised(captured!.refreshed); });
    fresh = [];
    await act(async () => { await promised(captured!.refreshed); });
    expect(current()).toEqual([{ id: "new" }]);
    act(() => tree.unmount());
  });

  it("keeps cached rows on screen when the background revalidate fails", async () => {
    const cached: ResourceCacheEntry<Row[]> = {
      data: [{ id: "cached" }],
      lastUpdatedAt: 1,
    };
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `offline:${param}`,
      loadCached: async () => cached,
      source: {
        kind: "plain",
        fetch: async () => {
          throw new Error("Offline");
        },
        persist: async (data) => ({ data, lastUpdatedAt: Date.now() }),
      },
    });

    harness(resource, "a");
    await flushEffects();

    expect(captured!.data).toEqual([{ id: "cached" }]);
    expect(captured!.currentNetworkData()).toBeNull();
    expect(captured!.error).toBeNull();
    expect(captured!.refreshError).toBe("Offline");
    expect(captured!.isInitialLoading).toBe(false);
  });

  it("takes a revalidate started elsewhere, keeping the value when it is unchanged", async () => {
    let fresh: Row[] = [{ id: "v1" }];
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `shared:${param}`,
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch: async () => fresh,
        persist: async () => null,
      },
    });

    harness(resource, "a");
    await flushEffects();
    const first = captured!.data;
    expect(first).toEqual([{ id: "v1" }]);

    fresh = [{ id: "v1" }];
    await act(async () => {
      await promised(resource.revalidate("a"));
    });
    expect(captured!.data).toBe(first);

    fresh = [{ id: "v2" }];
    await act(async () => {
      await promised(resource.revalidate("a"));
    });
    expect(captured!.data).toEqual([{ id: "v2" }]);

    fresh = [{ id: "other" }];
    await act(async () => {
      await promised(resource.revalidate("b"));
    });
    expect(captured!.data).toEqual([{ id: "v2" }]);
  });

  it("does not repaint a published answer with a disk copy read before it", async () => {
    let releaseCache!: (entry: ResourceCacheEntry<Row[]>) => void;
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `race:${param}`,
      loadCached: jest
        .fn()
        .mockImplementationOnce(
          () => new Promise<ResourceCacheEntry<Row[]>>((resolve) => {
            releaseCache = resolve;
          }),
        )
        .mockResolvedValue(null),
      source: {
        kind: "plain",
        fetch: jest
          .fn()
          .mockResolvedValueOnce([{ id: "fresh" }])
          .mockImplementation(() => new Promise(() => {})),
        persist: async () => null,
      },
    });

    harness(resource, "a");
    await flushEffects();
    await act(async () => {
      await promised(resource.revalidate("a"));
    });
    expect(captured!.data).toEqual([{ id: "fresh" }]);

    await act(async () => {
      releaseCache({ data: [{ id: "stale" }], lastUpdatedAt: 1 });
    });
    await flushEffects();
    expect(captured!.data).toEqual([{ id: "fresh" }]);
    expect(captured!.isInitialLoading).toBe(false);
  });

  it("reports an error when there is no cache to fall back on", async () => {
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `nocache:${param}`,
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch: async () => {
          throw new Error("Offline");
        },
        persist: async (data) => ({ data, lastUpdatedAt: Date.now() }),
      },
    });

    harness(resource, "a");
    await flushEffects();

    expect(captured!.data).toEqual([]);
    expect(captured!.error).toBe("Offline");
    expect(captured!.refreshError).toBeNull();
  });

  it("does not let a slow request for the old key overwrite the new one", async () => {
    const resolvers = new Map<string, (rows: Row[]) => void>();
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `switch:${param}`,
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch: (param) =>
          new Promise<Row[]>((resolve) => {
            resolvers.set(param, resolve);
          }),
        persist: async (data) => ({ data, lastUpdatedAt: Date.now() }),
      },
    });

    const { update } = harness(resource, "men");
    await flushEffects();

    update("women");
    await flushEffects();

    await act(async () => {
      resolvers.get("women")!([{ id: "women" }]);
      await Promise.resolve();
    });
    await flushEffects();
    expect(captured!.data).toEqual([{ id: "women" }]);

    await act(async () => {
      resolvers.get("men")!([{ id: "men" }]);
      await Promise.resolve();
    });
    await flushEffects();

    expect(captured!.data).toEqual([{ id: "women" }]);
  });

  it("stays idle until params arrive, then loads", async () => {
    const fetch = jest.fn(async () => [{ id: "fresh" }]);
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `gated:${param}`,
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch,
        persist: async (data) => ({ data, lastUpdatedAt: Date.now() }),
      },
    });

    function Harness({ param }: { param: string | null }) {
      captured = useMutableResource({
        resource,
        params: param === null ? null : [param],
        initialData: [],
      });
      return null;
    }

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Harness param={null} />);
    });
    await flushEffects();

    expect(fetch).not.toHaveBeenCalled();
    expect(captured!.isInitialLoading).toBe(false);

    act(() => {
      tree.update(<Harness param="a" />);
    });
    await flushEffects();

    expect(fetch).toHaveBeenCalledWith("a");
    expect(captured!.data).toEqual([{ id: "fresh" }]);
  });

  it("clears refreshError once a revalidate succeeds", async () => {
    let shouldFail = true;
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `recover:${param}`,
      loadCached: async () => ({ data: [{ id: "cached" }], lastUpdatedAt: 1 }),
      source: {
        kind: "plain",
        fetch: async () => {
          if (shouldFail) throw new Error("Offline");
          return [{ id: "fresh" }];
        },
        persist: async (data) => ({ data, lastUpdatedAt: Date.now() }),
      },
    });

    harness(resource, "a");
    await flushEffects();
    expect(captured!.refreshError).toBe("Offline");

    shouldFail = false;
    let refreshed: boolean | undefined;
    await act(async () => {
      refreshed = await promised(captured!.refreshed);
    });
    await flushEffects();

    expect(refreshed).toBe(true);
    expect(captured!.data).toEqual([{ id: "fresh" }]);
    expect(captured!.refreshError).toBeNull();
    expect(captured!.error).toBeNull();
  });

  it("resolves false from a refresh that failed, without rejecting", async () => {
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `refresh-outcome:${param}`,
      loadCached: async () => ({ data: [{ id: "cached" }], lastUpdatedAt: 1 }),
      source: {
        kind: "plain",
        fetch: async () => {
          throw new Error("Offline");
        },
        persist: async (data) => ({ data, lastUpdatedAt: Date.now() }),
      },
    });

    harness(resource, "a");
    await flushEffects();

    let refreshed: boolean | undefined;
    await act(async () => {
      refreshed = await promised(captured!.refreshed);
    });

    expect(refreshed).toBe(false);
    expect(captured!.data).toEqual([{ id: "cached" }]);
    expect(captured!.refreshError).toBe("Offline");
  });
  it("clears previous rows and metadata when selection becomes unavailable", async () => {
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `disabled:${param}`,
      loadCached: async () => null,
      source: {
        kind: "plain",
        fetch: async (param) => [{ id: param }],
        persist: async (data) => ({ data, lastUpdatedAt: 1 }),
      },
    });
    const { update } = harness(resource, "a");
    await flushEffects();
    expect(captured!.data).toEqual([{ id: "a" }]);

    update(null);
    await flushEffects();
    expect(captured!.data).toEqual([]);
    expect(captured!.source).toBeNull();
    expect(captured!.lastUpdatedAt).toBeNull();
    expect(captured!.isInitialLoading).toBe(false);
    expect(captured!.isRefreshing).toBe(false);
  });

  it("reports a new key failure as an initial error after a warm previous key", async () => {
    const resource = createPromisedResource<Row[], [string]>({
      getKey: (param) => `warm-switch:${param}`,
      loadCached: async (param) => param === "a"
        ? { data: [{ id: "a" }], lastUpdatedAt: 1 }
        : null,
      source: {
        kind: "plain",
        fetch: async (param) => {
          if (param === "b") throw new Error("New key unavailable");
          return [{ id: "a" }];
        },
        persist: async (data) => ({ data, lastUpdatedAt: 1 }),
      },
    });
    const { update } = harness(resource, "a");
    await flushEffects();
    expect(captured!.source).not.toBeNull();
    update("b");
    await flushEffects();
    expect(captured!.data).toEqual([]);
    expect(captured!.error).toBe("New key unavailable");
    expect(captured!.refreshError).toBeNull();
  });

  describe("the render where the key changes", () => {
    function recordingHarness(
      resource: ReturnType<typeof createPromisedResource<Row[], [string]>>,
    ) {
      const renders: { param: string | null; isInitialLoading: boolean; ids: string[] }[] = [];
      function Recorder({ param }: { param: string | null }) {
        const state = useMutableResource({
          resource,
          params: param === null ? null : [param],
          initialData: [],
        });
        renders.push({
          param,
          isInitialLoading: state.isInitialLoading,
          ids: state.data.map((row) => row.id),
        });
        return null;
      }
      let tree!: ReturnType<typeof create>;
      act(() => {
        tree = create(<Recorder param={null} />);
      });
      return {
        renders,
        tree,
        show: (param: string | null) =>
          act(() => {
            tree.update(<Recorder param={param} />);
          }),
      };
    }

    function rowsResource() {
      return createPromisedResource<Row[], [string]>({
        getKey: (param) => `rows:${param}`,
        loadCached: async (param) => ({ data: [{ id: param }], lastUpdatedAt: 1 }),
        source: {
          kind: "plain",
          fetch: async (param) => [{ id: param }],
          persist: async () => undefined,
        },
      });
    }

    it("reports loading on the first render with params (null to A)", async () => {
      const { renders, tree, show } = recordingHarness(rowsResource());
      expect(renders.at(-1)).toEqual({ param: null, isInitialLoading: false, ids: [] });

      const before = renders.length;
      show("A");
      const forA = renders.slice(before).filter((render) => render.ids.length === 0);
      expect(forA.length).toBeGreaterThan(0);
      expect(forA.every((render) => render.isInitialLoading)).toBe(true);

      await flushEffects();
      expect(renders.at(-1)).toEqual({ param: "A", isInitialLoading: false, ids: ["A"] });
      act(() => tree.unmount());
    });

    it("reports loading on the render that switches from a loaded A to B", async () => {
      const { renders, tree, show } = recordingHarness(rowsResource());
      show("A");
      await flushEffects();
      expect(renders.at(-1)).toMatchObject({ param: "A", isInitialLoading: false });

      const before = renders.length;
      show("B");
      const firstForB = itemAt(renders, before);
      expect(firstForB.param).toBe("B");
      expect(firstForB.isInitialLoading).toBe(true);

      await flushEffects();
      expect(renders.at(-1)).toEqual({ param: "B", isInitialLoading: false, ids: ["B"] });
      act(() => tree.unmount());
    });
  });
});
