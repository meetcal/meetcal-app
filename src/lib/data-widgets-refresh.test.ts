import * as Effect from "effect/Effect";

import {
  createDataWidgetRefresher,
  DATA_WIDGET_REFRESH_AFTER_FIRST_SCREEN_MS,
  DATA_WIDGET_REFRESH_MAX_LAUNCH_DEFER_MS,
  DATA_WIDGET_REFRESH_MIN_INTERVAL_MS,
  DATA_WIDGET_SOURCE_MAX_AGE_MS,
  dataWidgetSource,
  launchSettledAfter,
  widgetSource,
  type DataWidgetRefreshDeps,
} from "@/lib/data-widgets-refresh";
import { attempting, promised } from "@/lib/effects";
import type { MutableResource } from "@/lib/data/mutable-resource";
import {
  buildLockedDataWidgetPayloads,
  defaultWidgetSettings,
  type DataWidgetPayloads,
  type DataWidgetSourceData,
  type WidgetSettings,
} from "@/utils/dataWidgets";
import type { InstalledDataWidgets } from "@/utils/installedDataWidgets";
import { flushPromises } from "@/test-support/async";
import { promising } from "@/test-support/promising";
import { itemAt } from "@/test-support/checked-access";
import { qualifyingTotalsResource } from "@/lib/database/fetch-qualifying-totals";
import { standardsResource } from "@/lib/database/fetch-standards";
import { intlRankingsResource } from "@/lib/database/fetchIntlRankings";

const source: DataWidgetSourceData = {
  totalsData: {
    Nationals: { Senior: { Men: { "89": 300 } } },
  } as unknown as DataWidgetSourceData["totalsData"],
  standardsData: {
    u15: { men: [], women: [] },
    youth: { men: [], women: [] },
    junior: { men: [], women: [] },
    senior: { men: [{ weightClass: "89", a: 330, b: 310 }], women: [] },
  },
  intlRankings: [
    {
      meet: "Worlds",
      ranking: 1,
      name: "A Lifter",
      weightClass: "89",
      total: 350,
      percentA: 101,
      gender: "Men",
      ageCategory: "Senior",
    },
  ] as unknown as DataWidgetSourceData["intlRankings"],
};

const storedSettings: WidgetSettings = {
  ...defaultWidgetSettings,
  intlRankings: { meet: "Worlds", ageCategory: "Senior", gender: "Men" },
};

function writtenPayloads(sync: DataWidgetRefreshDeps["sync"], index: number): DataWidgetPayloads {
  const [{ qualifyingTotals, standards, intlRankings }] = itemAt(jest.mocked(sync).mock.calls, index);
  if (!qualifyingTotals || !standards || !intlRankings) {
    throw new Error("Expected widget payloads, got cleared payloads");
  }
  return { qualifyingTotals, standards, intlRankings };
}

async function untilSourceRequested() {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

type PromisedReads = {
  installedWidgets: () => Promise<InstalledDataWidgets>;
  launchSettled: () => Promise<void>;
  loadSource: (now: number) => Promise<DataWidgetSourceData | null>;
  loadSettings: () => Promise<WidgetSettings>;
  saveSettings: (settings: WidgetSettings) => Promise<void>;
};
type PromisedDeps = Omit<DataWidgetRefreshDeps, keyof PromisedReads> & PromisedReads;

function setup(overrides: Partial<PromisedDeps> = {}) {
  let now = 1_000_000;
  let writeCount = 0;
  const deps: PromisedDeps = {
    now: () => now,
    isAvailable: () => true,
    installedWidgets: jest.fn(async () => "some" as const),
    launchSettled: jest.fn(async () => {}),
    loadSource: jest.fn(async () => source),
    loadSettings: jest.fn(async () => storedSettings),
    saveSettings: jest.fn(async () => {}),
    sync: jest.fn(() => {
      writeCount += 1;
    }),
    getWriteCount: () => writeCount,
    ...overrides,
  };
  const { refresh } = createDataWidgetRefresher({
    ...deps,
    installedWidgets: attempting(() => deps.installedWidgets()),
    launchSettled: attempting(() => deps.launchSettled()),
    loadSource: (at) => attempting(() => deps.loadSource(at)),
    loadSettings: attempting(() => deps.loadSettings()),
    saveSettings: (settings) => attempting(() => deps.saveSettings(settings)),
  });
  return {
    deps,
    refresher: { refresh: promising(refresh) },
    advance: (ms: number) => {
      now += ms;
    },
    simulateScreenWrite: () => {
      writeCount += 1;
    },
  };
}

describe("createDataWidgetRefresher", () => {
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("builds the payloads from the stored settings and writes them", async () => {
    const { deps, refresher } = setup();

    await expect(refresher.refresh(true)).resolves.toBe("synced");

    expect(deps.sync).toHaveBeenCalledTimes(1);
    const payloads = writtenPayloads(deps.sync, 0);
    expect(payloads.qualifyingTotals.rows).toEqual([
      { leading: "89", title: "", trailing: "300kg" },
    ]);
    expect(payloads.intlRankings.rows[0]).toMatchObject({ title: "A Lifter" });
    expect(deps.saveSettings).not.toHaveBeenCalled();
  });

  it("does nothing, and fetches nothing, without the native module", async () => {
    const { deps, refresher } = setup({ isAvailable: () => false });
    await expect(refresher.refresh(true)).resolves.toBe("unavailable");
    expect(deps.loadSource).not.toHaveBeenCalled();
  });

  it("shares one run between concurrent callers", async () => {
    let release: (value: DataWidgetSourceData) => void = () => {};
    const { deps, refresher } = setup({
      loadSource: jest.fn(
        () =>
          new Promise<DataWidgetSourceData>((resolve) => {
            release = resolve;
          }),
      ),
    });

    const first = refresher.refresh(true);
    const second = refresher.refresh(true);
    await untilSourceRequested();
    release(source);

    await expect(first).resolves.toBe("synced");
    await expect(second).resolves.toBe("synced");
    expect(deps.loadSource).toHaveBeenCalledTimes(1);
    expect(deps.sync).toHaveBeenCalledTimes(1);
  });

  it("throttles repeat refreshes (foregrounds) inside the minimum interval", async () => {
    const { deps, refresher, advance } = setup();

    await refresher.refresh(true);
    advance(DATA_WIDGET_REFRESH_MIN_INTERVAL_MS - 1);
    await expect(refresher.refresh(true)).resolves.toBe("throttled");
    expect(deps.loadSource).toHaveBeenCalledTimes(1);

    advance(1);
    await expect(refresher.refresh(true)).resolves.toBe("unchanged");
    expect(deps.loadSource).toHaveBeenCalledTimes(2);
    expect(deps.sync).toHaveBeenCalledTimes(1);
  });

  it("rewrites identical payloads after another writer touched the widgets", async () => {
    const { deps, refresher, advance, simulateScreenWrite } = setup();

    await refresher.refresh(true);
    simulateScreenWrite();
    advance(DATA_WIDGET_REFRESH_MIN_INTERVAL_MS);

    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(deps.sync).toHaveBeenCalledTimes(2);
  });

  it("leaves the widgets alone when a source cannot be read", async () => {
    const { deps, refresher } = setup({ loadSource: jest.fn(async () => null) });
    await expect(refresher.refresh(true)).resolves.toBe("no-data");
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it("leaves the widgets alone when the filters do not resolve against the data", async () => {
    const { deps, refresher } = setup({
      loadSource: jest.fn(async () => ({ ...source, intlRankings: [] })),
    });
    await expect(refresher.refresh(true)).resolves.toBe("unresolved");
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it("persists healed filters before writing the widget", async () => {
    const order: string[] = [];
    const { deps, refresher } = setup({
      loadSettings: jest.fn(async () => ({
        ...storedSettings,
        intlRankings: { meet: "Old Meet", ageCategory: "Senior", gender: "Men" as const },
      })),
      saveSettings: jest.fn(async () => {
        order.push("save");
      }),
    });
    jest.mocked(deps.sync).mockImplementation(() => {
      order.push("sync");
    });

    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(deps.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        intlRankings: expect.objectContaining({ meet: "Worlds" }),
      }),
    );
    expect(order).toEqual(["save", "sync"]);
  });

  it("does not overwrite a write the settings screen made while it was loading", async () => {
    let release: (value: DataWidgetSourceData) => void = () => {};
    const { deps, refresher, simulateScreenWrite } = setup({
      loadSource: jest.fn(
        () =>
          new Promise<DataWidgetSourceData>((resolve) => {
            release = resolve;
          }),
      ),
    });

    const pending = refresher.refresh(true);
    simulateScreenWrite();
    await untilSourceRequested();
    release(source);

    await expect(pending).resolves.toBe("superseded");
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it("does not hold back the next refresh after the settings screen superseded one", async () => {
    let release: (value: DataWidgetSourceData) => void = () => {};
    const { deps, refresher, simulateScreenWrite } = setup({
      loadSource: jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<DataWidgetSourceData>((resolve) => {
              release = resolve;
            }),
        )
        .mockResolvedValue(source),
    });

    const pending = refresher.refresh(true);
    simulateScreenWrite();
    await untilSourceRequested();
    release(source);
    await expect(pending).resolves.toBe("superseded");

    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(deps.sync).toHaveBeenCalledTimes(1);
  });

  it("does not save healed filters once the settings screen has started a commit", async () => {
    let release: (value: DataWidgetSourceData) => void = () => {};
    const { deps, refresher, simulateScreenWrite } = setup({
      loadSource: jest.fn(
        () =>
          new Promise<DataWidgetSourceData>((resolve) => {
            release = resolve;
          }),
      ),
      loadSettings: jest.fn(async () => ({
        ...storedSettings,
        intlRankings: { meet: "Old Meet", ageCategory: "Senior", gender: "Men" as const },
      })),
    });

    const pending = refresher.refresh(true);
    simulateScreenWrite();
    await untilSourceRequested();
    release(source);

    await expect(pending).resolves.toBe("superseded");
    expect(deps.saveSettings).not.toHaveBeenCalled();
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it("yields when the screen commits while the healed filters are being saved", async () => {
    const { deps, refresher, simulateScreenWrite } = setup({
      loadSettings: jest.fn(async () => ({
        ...storedSettings,
        intlRankings: { meet: "Old Meet", ageCategory: "Senior", gender: "Men" as const },
      })),
      saveSettings: jest.fn(async () => {
        simulateScreenWrite();
      }),
    });

    await expect(refresher.refresh(true)).resolves.toBe("superseded");
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it("never rejects, and a run that found no data does not throttle the next one", async () => {
    const { deps, refresher } = setup({
      loadSettings: jest
        .fn()
        .mockRejectedValueOnce(new Error("storage"))
        .mockResolvedValue(storedSettings),
    });

    await expect(refresher.refresh(true)).resolves.toBe("no-data");
    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(deps.sync).toHaveBeenCalledTimes(1);
  });

  it("answers a write that throws like any other failure, and writes on the next refresh", async () => {
    const { deps, refresher } = setup();
    const refusal = new Error("no app group");
    jest.mocked(deps.sync).mockImplementationOnce(() => {
      throw refusal;
    });

    await expect(refresher.refresh(true)).resolves.toBe("no-data");
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), refusal);
    await expect(refresher.refresh(true)).resolves.toBe("synced");
  });

  it("retries at the next foreground after an offline launch with no cache", async () => {
    const loadSource = jest
      .fn<Promise<DataWidgetSourceData | null>, [number]>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(source);
    const { refresher } = setup({ loadSource });

    await expect(refresher.refresh(true)).resolves.toBe("no-data");
    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(loadSource).toHaveBeenCalledTimes(2);
  });

  describe("premium entitlement", () => {
    it("writes the subscribe payloads, and fetches nothing, without the entitlement", async () => {
      const { deps, refresher } = setup();

      await expect(refresher.refresh(false)).resolves.toBe("locked");

      expect(deps.loadSource).not.toHaveBeenCalled();
      expect(deps.sync).toHaveBeenCalledTimes(1);
      const payloads = writtenPayloads(deps.sync, 0);
      expect(payloads).toEqual(buildLockedDataWidgetPayloads());
      for (const payload of Object.values(payloads)) {
        expect(payload.rows).toEqual([]);
        expect(payload.emptyMessage).toMatch(/^Subscribe in MeetCal/);
      }
    });

    it("leaves the widgets alone while the entitlement is unknown", async () => {
      const { deps, refresher } = setup();

      await expect(refresher.refresh(null)).resolves.toBe("entitlement-unknown");
      expect(deps.loadSource).not.toHaveBeenCalled();
      expect(deps.sync).not.toHaveBeenCalled();
      await expect(refresher.refresh(true)).resolves.toBe("synced");
    });

    it("writes the data at once after a purchase, inside the throttle window", async () => {
      const { deps, refresher, advance } = setup();

      await expect(refresher.refresh(false)).resolves.toBe("locked");
      advance(1);
      await expect(refresher.refresh(true)).resolves.toBe("synced");
      expect(writtenPayloads(deps.sync, 1).qualifyingTotals.rows).toHaveLength(1);
    });

    it("locks the widgets at once when the entitlement ends", async () => {
      const { deps, refresher, advance } = setup();

      await refresher.refresh(true);
      advance(1);
      await expect(refresher.refresh(false)).resolves.toBe("locked");
      expect(itemAt(jest.mocked(deps.sync).mock.calls, 1)[0]).toEqual(buildLockedDataWidgetPayloads());
    });

    it("runs a changed answer after the run in flight instead of sharing it", async () => {
      let release: (value: DataWidgetSourceData) => void = () => {};
      const { deps, refresher } = setup({
        loadSource: jest.fn(
          () =>
            new Promise<DataWidgetSourceData>((resolve) => {
              release = resolve;
            }),
        ),
      });

      const subscribed = refresher.refresh(true);
      const expired = refresher.refresh(false);
      await untilSourceRequested();
      release(source);

      await expect(subscribed).resolves.toBe("synced");
      await expect(expired).resolves.toBe("locked");
      expect(jest.mocked(deps.sync).mock.calls.at(-1)?.[0]).toEqual(
        buildLockedDataWidgetPayloads(),
      );
    });

    it("drops a queued answer the entitlement changed back from (true, false, true)", async () => {
      let release: (value: DataWidgetSourceData) => void = () => {};
      const { deps, refresher } = setup({
        loadSource: jest.fn(
          () =>
            new Promise<DataWidgetSourceData>((resolve) => {
              release = resolve;
            }),
        ),
      });

      const first = refresher.refresh(true);
      const lapsed = refresher.refresh(false);
      const back = refresher.refresh(true);
      await untilSourceRequested();
      release(source);

      await expect(first).resolves.toBe("synced");
      await expect(back).resolves.toBe("synced");
      await expect(lapsed).resolves.toBe("superseded");
      expect(deps.sync).toHaveBeenCalledTimes(1);
      expect(jest.mocked(deps.sync).mock.calls.at(-1)?.[0]).not.toEqual(buildLockedDataWidgetPayloads());
    });

    it("does not rewrite the subscribe payloads it already wrote", async () => {
      const { deps, refresher, advance } = setup();

      await refresher.refresh(false);
      advance(DATA_WIDGET_REFRESH_MIN_INTERVAL_MS);
      await expect(refresher.refresh(false)).resolves.toBe("unchanged");
      expect(deps.sync).toHaveBeenCalledTimes(1);
    });
  });
});

describe("widgetSource", () => {
  const now = 10 * DATA_WIDGET_SOURCE_MAX_AGE_MS;

  function resource(
    cached: { data: string; lastUpdatedAt: number | null } | null,
    revalidate: () => Promise<string>,
  ): MutableResource<string, []> {
    return {
      getKey: () => "key",
      loadCached: jest.fn(() => Effect.succeed(cached)),
      revalidate: jest.fn(),
      revalidateWithCached: jest.fn(() =>
        attempting(async () => ({
          data: await revalidate(),
          changed: true,
          lastUpdatedAt: now,
          source: "network" as const,
        })),
      ),
      revalidateShown: jest.fn(),
      publishFresh: jest.fn(),
      subscribe: jest.fn(() => () => {}),
      isEqual: (left, right) => left === right,
    };
  }

  it("uses a fresh cached copy without a network request", async () => {
    const r = resource({ data: "cached", lastUpdatedAt: now - 1 }, async () => "fresh");
    await expect(promised(widgetSource(r, now, new Map()))).resolves.toBe("cached");
    expect(r.revalidateWithCached).not.toHaveBeenCalled();
  });

  it("revalidates an old cached copy", async () => {
    const r = resource(
      { data: "cached", lastUpdatedAt: now - DATA_WIDGET_SOURCE_MAX_AGE_MS },
      async () => "fresh",
    );
    await expect(promised(widgetSource(r, now, new Map()))).resolves.toBe("fresh");
  });

  it("does not refetch an unchanged table on every refresh once its stamp is old", async () => {
    const stale = { data: "same", lastUpdatedAt: now - 2 * DATA_WIDGET_SOURCE_MAX_AGE_MS };
    const r = resource(stale, async () => "same");
    const log = new Map<string, number>();

    await expect(promised(widgetSource(r, now, log))).resolves.toBe("same");
    await expect(promised(widgetSource(r, now + 60_000, log))).resolves.toBe("same");
    expect(r.revalidateWithCached).toHaveBeenCalledTimes(1);

    await expect(promised(widgetSource(r, now + DATA_WIDGET_SOURCE_MAX_AGE_MS, log))).resolves.toBe("same");
    expect(r.revalidateWithCached).toHaveBeenCalledTimes(2);
  });

  it("does not record a check that failed", async () => {
    const r = resource({ data: "cached", lastUpdatedAt: null }, async () => {
      throw new Error("Offline");
    });
    const log = new Map<string, number>();
    await promised(widgetSource(r, now, log));
    expect(log.size).toBe(0);
  });

  it("falls back to the stale copy when the network fails", async () => {
    const r = resource({ data: "cached", lastUpdatedAt: null }, async () => {
      throw new Error("Offline");
    });
    await expect(promised(widgetSource(r, now, new Map()))).resolves.toBe("cached");
  });

  it("compares the server's answer with the stored copy it read", async () => {
    const stale = { data: "cached", lastUpdatedAt: null };
    const r = resource(stale, async () => "fresh");
    await promised(widgetSource(r, now, new Map()));
    expect(r.revalidateWithCached).toHaveBeenCalledWith(stale);
  });

  it("asks the server when the stored copy cannot be read", async () => {
    const r = { ...resource(null, async () => "fresh"), loadCached: () => Effect.fail(new Error("disk")) };
    await expect(promised(widgetSource(r, now, new Map()))).resolves.toBe("fresh");
  });

  it("is null with neither cache nor network", async () => {
    const r = resource(null, async () => {
      throw new Error("Offline");
    });
    await expect(promised(widgetSource(r, now, new Map()))).resolves.toBeNull();
  });
});

describe("dataWidgetSource", () => {
  const TABLES = [qualifyingTotalsResource, standardsResource, intlRankingsResource];

  afterEach(() => jest.restoreAllMocks());

  it.each([0, 1, 2])("is nothing, not a partial set, when table %i cannot be read", async (missing) => {
    TABLES.forEach((table, index) => {
      jest.spyOn(table, "loadCached").mockReturnValue(Effect.succeed(null));
      jest
        .spyOn(table, "revalidateWithCached")
        .mockReturnValue(index === missing ? Effect.fail(new Error("Offline")) : Effect.succeed({ data: [{}] } as never));
    });
    await expect(promised(dataWidgetSource(0))).resolves.toBeNull();
  });

  it("asks for the three tables at the same time", async () => {
    const waiting = TABLES.map((table) => {
      jest.spyOn(table, "loadCached").mockReturnValue(Effect.succeed(null));
      return jest.spyOn(table, "revalidateWithCached").mockReturnValue(Effect.never);
    });
    void promised(dataWidgetSource(0));
    await flushPromises();
    waiting.forEach((asked) => expect(asked).toHaveBeenCalledTimes(1));
  });
});

describe("data widget refresh at launch", () => {
  it("fetches nothing for a subscriber with no data widget installed, and checks again next time", async () => {
    const installedWidgets = jest.fn<Promise<"some" | "none" | "unknown">, []>(async () => "none");
    const { deps, refresher } = setup({ installedWidgets });
    await expect(refresher.refresh(true)).resolves.toBe("no-widgets");
    expect(deps.loadSource).not.toHaveBeenCalled();
    expect(deps.sync).toHaveBeenCalledTimes(1);

    installedWidgets.mockResolvedValueOnce("some");
    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(deps.loadSource).toHaveBeenCalledTimes(1);
  });

  it("clears every data widget snapshot once no data widget is installed, so Siri asks live", async () => {
    const installedWidgets = jest.fn<Promise<"some" | "none" | "unknown">, []>(async () => "some");
    const { deps, refresher, advance } = setup({ installedWidgets });
    await expect(refresher.refresh(true)).resolves.toBe("synced");

    installedWidgets.mockResolvedValue("none");
    advance(DATA_WIDGET_REFRESH_MIN_INTERVAL_MS);
    await expect(refresher.refresh(true)).resolves.toBe("no-widgets");
    expect(deps.sync).toHaveBeenCalledTimes(2);
    expect(itemAt(jest.mocked(deps.sync).mock.calls, 1)[0]).toEqual({
      qualifyingTotals: null,
      standards: null,
      intlRankings: null,
    });
  });

  it("does not clear the snapshots again while they are still cleared", async () => {
    const { deps, refresher, simulateScreenWrite } = setup({ installedWidgets: async () => "none" });
    await expect(refresher.refresh(true)).resolves.toBe("no-widgets");
    await expect(refresher.refresh(true)).resolves.toBe("no-widgets");
    expect(deps.sync).toHaveBeenCalledTimes(1);

    simulateScreenWrite();
    await expect(refresher.refresh(true)).resolves.toBe("no-widgets");
    expect(deps.sync).toHaveBeenCalledTimes(2);
  });

  it("does not clear a write the settings screen made while the installed widgets were listed", async () => {
    const screen = { write: () => {} };
    const { deps, refresher, simulateScreenWrite } = setup({
      installedWidgets: async () => {
        screen.write();
        return "none";
      },
    });
    screen.write = simulateScreenWrite;
    await expect(refresher.refresh(true)).resolves.toBe("superseded");
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it("refreshes when the installed widgets cannot be listed (a build without the method)", async () => {
    const { deps, refresher } = setup({ installedWidgets: async () => "unknown" });
    await expect(refresher.refresh(true)).resolves.toBe("synced");
    expect(deps.loadSource).toHaveBeenCalledTimes(1);
  });

  it("waits for the launch to settle before reading any source", async () => {
    let settle: () => void = () => undefined;
    const launchSettled = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const { deps, refresher } = setup({ launchSettled });
    const pending = refresher.refresh(true);
    await Promise.resolve();
    expect(deps.loadSource).not.toHaveBeenCalled();
    settle();
    await expect(pending).resolves.toBe("synced");
  });

  it("writes the locked payloads without waiting for the launch", async () => {
    const launchSettled = jest.fn(() => new Promise<void>(() => {}));
    const { deps, refresher } = setup({ launchSettled });
    await expect(refresher.refresh(false)).resolves.toBe("locked");
    expect(deps.sync).toHaveBeenCalledTimes(1);
  });
});

describe("launchSettledAfter", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it(`resolves ${DATA_WIDGET_REFRESH_AFTER_FIRST_SCREEN_MS} ms after the first screen, once per process`, async () => {
    let firstScreen: () => void = () => undefined;
    const settled = jest.fn();
    const launchSettled = launchSettledAfter(() => new Promise<void>((resolve) => (firstScreen = resolve)));
    void promised(launchSettled).then(settled);
    await jest.advanceTimersByTimeAsync(5000);
    expect(settled).not.toHaveBeenCalled();
    firstScreen();
    await jest.advanceTimersByTimeAsync(DATA_WIDGET_REFRESH_AFTER_FIRST_SCREEN_MS);
    expect(settled).toHaveBeenCalled();
    const again = jest.fn();
    void promised(launchSettled).then(again);
    await jest.advanceTimersByTimeAsync(0);
    expect(again).toHaveBeenCalled();
  });

  it(`gives up waiting after ${DATA_WIDGET_REFRESH_MAX_LAUNCH_DEFER_MS} ms when no screen settles`, async () => {
    const settled = jest.fn();
    void promised(launchSettledAfter(() => new Promise<void>(() => {}))).then(settled);
    await jest.advanceTimersByTimeAsync(DATA_WIDGET_REFRESH_MAX_LAUNCH_DEFER_MS);
    expect(settled).toHaveBeenCalled();
  });
});
