import React from "react";
import { Alert, Platform, StyleSheet, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import OfflineDataScreen from "@/app/schedule-toolbar/offline-data";
import DownloadRow from "@/components/offline/DownloadRow";
import { OFFLINE_CACHE_KEYS } from "@/lib/database/offline-cache";
import { resetOfflineActivityForTests } from "@/lib/database/offline-activity";
import { itemAt } from "@/test-support/checked-access";
import type { MeetsListState } from "@/lib/meets-list-state";
import { deferred, flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockPaywallProps: unknown[] = [];
jest.mock("@/components/paywall/PaywallView", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    PaywallView: (props: unknown) => {
      mockPaywallProps.push(props);
      return <Text>Paywall</Text>;
    },
  };
});

type HeaderItem = { label: string; disabled: boolean; onPress: () => void };
type ScreenOptions = { unstable_headerRightItems?: () => HeaderItem[]; headerRight?: () => React.ReactElement };
let mockScreenOptions: ScreenOptions = {};
jest.mock("expo-router", () => ({
  usePathname: () => "/schedule-toolbar/offline-data",
  useLocalSearchParams: () => ({}),
  Stack: {
    Screen: ({ options }: { options: ScreenOptions }) => {
      mockScreenOptions = options;
      return null;
    },
  },
}));

let mockIsSubscribed: boolean | null = true;
let mockIsSubscriptionLoading = false;
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({
    isSubscribed: mockIsSubscribed,
    isLoading: mockIsSubscriptionLoading,
    recheckSubscription: () => {},
  }),
}));

jest.mock("@/utils/dateTime", () => ({
  ...jest.requireActual("@/utils/dateTime"),
  getAnywhereOnEarthDate: () => "2099-06-15",
}));

const MEETS = [
  { name: "Meet A", dates: { start: "2099-06-20", end: "2099-06-22" } },
  { name: "Meet B", dates: { start: "2099-07-01", end: "2099-07-02" } },
  { name: "Meet Far", dates: { start: "2099-09-01", end: "2099-09-02" } },
];
let mockMeets = MEETS;
let mockMeetsState: MeetsListState = "ready";
const mockRefreshAvailableMeets = jest.fn(async () => {});
const mockShowToast = jest.fn();
jest.mock("@/lib/toast", () => ({ showToast: (toast: unknown) => mockShowToast(toast) }));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    availableMeets: mockMeets,
    currentMeets: () => mockMeets,
    meetsState: mockMeetsState,
    refreshAvailableMeets: mockRefreshAvailableMeets,
    isLoading: false,
  }),
}));

jest.mock("@/lib/api/server-clock", () => jest.requireActual<typeof import("@/test-support/mocked-clock")>("@/test-support/mocked-clock").mockedServerClock(() => null));
jest.mock("@/lib/networkUtils", () => ({ isNetworkAvailable: async () => true, watchNetworkStatus: () => () => undefined }));

const mockDownloadStandards = jest.fn(async () => {});
jest.mock("@/lib/database/fetch-standards", () => ({
  standardsDownloaded: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockDownloadStandards()),
}));

const mockPrefetchMeetData = jest.fn(async (_meet: string, _options?: unknown) => {});
jest.mock("@/lib/database/meet-manager", () => ({
  fullMeetPrefetched: jest.requireActual<typeof import("@/test-support/mocked-downloads")>("@/test-support/mocked-downloads").mockedPrefetch((meet, options) => mockPrefetchMeetData(meet, options)),
}));

let mockDownloadedMeets = new Set<string>();
const mockGetExplicitlyDownloadedMeetIds = jest.fn(async () => new Set(mockDownloadedMeets));
const mockClearMeetData = jest.fn(async (meet: string, _options?: unknown) => {
  mockDownloadedMeets.delete(meet);
});
const mockMarkMeetExplicitlyDownloaded = jest.fn(
  async (meet: string, downloaded: boolean, _options?: unknown) => {
    if (downloaded) mockDownloadedMeets.add(meet);
  },
);
jest.mock("@/lib/database/athlete-history-clears", () => ({
  allAthleteHistoryCleared: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(jest.fn(async () => ({ failed: 0 }))),
}));
jest.mock("@/lib/database/meet-data-clears", () => ({
  meetDataCleared: (meet: string, options?: unknown) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockClearMeetData(meet, options)),
}));
jest.mock("@/lib/database/meet-downloads-registry", () =>
  jest.requireActual<typeof import("@/test-support/mocked-downloads")>("@/test-support/mocked-downloads").mockedDownloads(() => ({ ids: mockGetExplicitlyDownloadedMeetIds, record: mockMarkMeetExplicitlyDownloaded })),
);
const SYNCED_AT = Date.UTC(2099, 5, 1);
let mockSyncTime: number | null = SYNCED_AT;
const mockGetDownloadSyncTime = jest.fn(async () => mockSyncTime);
jest.mock("@/lib/database/meet-package-health", () => ({
  downloadSyncTime: () => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockGetDownloadSyncTime()),
}));

type AlertButton = { text: string; onPress?: () => unknown };
let alertSpy: jest.SpyInstance;

async function mount() {
  const tree = renderTree(<OfflineDataScreen />);
  await flushEffects();
  return tree;
}

function rows(tree: ReactTestRenderer) {
  return tree.root.findAllByType(DownloadRow);
}

function row(tree: ReactTestRenderer, title: string) {
  return itemAt(
    tree.root.findAll((node) => node.type === DownloadRow && node.props.title === title),
    0,
  );
}

function rowPressable(tree: ReactTestRenderer, title: string) {
  return pressableIn(row(tree, title));
}

function pressableIn(node: ReturnType<typeof row>) {
  const [pressable] = node.findAll((n) => n !== node && typeof n.props.onPress === "function");
  if (!pressable) throw new Error("row has no pressable");
  return pressable;
}

async function pressRow(tree: ReactTestRenderer, title: string) {
  const pressable = rowPressable(tree, title);
  if (pressable.props.disabled) return;
  await act(async () => {
    await pressable.props.onPress();
  });
  await flushEffects();
}

function labelled(tree: ReactTestRenderer, label: string) {
  const [pressable] = tree.root.findAll((node) => node.props.accessibilityLabel === label && typeof node.props.onPress === "function");
  if (!pressable) throw new Error(`nothing to press is labelled ${label}`);
  return pressable;
}

async function pressLabelled(tree: ReactTestRenderer, label: string) {
  const pressable = labelled(tree, label);
  await act(async () => {
    await pressable.props.onPress();
  });
  await flushEffects();
}

function headerItem(label: string): HeaderItem {
  const item = mockScreenOptions.unstable_headerRightItems?.().find((i) => i.label === label);
  if (!item) throw new Error(`no header item ${label}`);
  return item;
}

function lastAlertButtons(): AlertButton[] {
  return alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
}

beforeEach(async () => {
  resetOfflineActivityForTests();
  jest.clearAllMocks();
  mockIsSubscribed = true;
  mockIsSubscriptionLoading = false;
  mockScreenOptions = {};
  mockSyncTime = SYNCED_AT;
  mockGetDownloadSyncTime.mockImplementation(async () => mockSyncTime);
  mockDownloadedMeets = new Set(["Meet A"]);
  mockMeets = MEETS;
  mockMeetsState = "ready";
  mockRefreshAvailableMeets.mockImplementation(async () => {});
  mockGetExplicitlyDownloadedMeetIds.mockImplementation(async () => new Set(mockDownloadedMeets));
  mockPrefetchMeetData.mockImplementation(async () => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(
    OFFLINE_CACHE_KEYS.standards,
    JSON.stringify({ data: { any: "rows" }, lastSynced: Date.UTC(2099, 5, 1) }),
  );
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("OfflineDataScreen", () => {
  const shows = (tree: ReactTestRenderer, text: string) =>
    tree.root.findAll((node) => node.props.children === text).length > 0;
  const retryButton = (tree: ReactTestRenderer) =>
    tree.root.findAll(
      (node) => typeof node.props.onPress === "function" && node.findAll((child) => child.props.children === "Retry").length > 0,
    ).at(-1);

  it.each<[MeetsListState, string, boolean]>([
    ["ready", "No meets available right now.", false],
    ["loading", "Loading meets...", false],
    ["failed", "Couldn't load meets. Check your connection and try again.", true],
  ])("with no meets and the list %s, says %s", async (state, message, offersRetry) => {
    mockMeets = [];
    mockMeetsState = state;
    const tree = await mount();
    expect(shows(tree, message)).toBe(true);
    expect(retryButton(tree) !== undefined).toBe(offersRetry);
  });

  it("asks for the meets again on Retry, and says when that fails too", async () => {
    mockMeets = [];
    mockMeetsState = "failed";
    const answer = deferred<void>();
    mockRefreshAvailableMeets.mockImplementation(() => answer.promise);
    const tree = await mount();
    act(() => {
      retryButton(tree)?.props.onPress();
    });
    expect(mockRefreshAvailableMeets).toHaveBeenCalledTimes(1);
    expect(shows(tree, "Loading meets...")).toBe(true);
    expect(retryButton(tree)).toBeUndefined();

    await act(async () => answer.reject(new Error("Network request failed")));
    await flushEffects();
    expect(mockShowToast).toHaveBeenCalledWith({
      type: "error",
      message: "Couldn't load meets. Check your connection and try again.",
    });
    expect(retryButton(tree)).toBeDefined();
  });

  it("holds a row the meets list added until its status is read", async () => {
    const tree = await mount();
    const gate = deferred();
    mockGetExplicitlyDownloadedMeetIds.mockImplementationOnce(async () => {
      await gate.promise;
      return new Set(mockDownloadedMeets);
    });
    mockDownloadedMeets.add("Meet C");
    mockMeets = [...MEETS.slice(0, 2), { name: "Meet C", dates: { start: "2099-06-25", end: "2099-06-26" } }, itemAt(MEETS, 2)];
    await act(async () => {
      tree.update(<OfflineDataScreen />);
    });

    expect(row(tree, "Meet C").props.subtitle).toBe("Checking…");
    expect(rowPressable(tree, "Meet C").props.disabled).toBe(true);
    expect(rowPressable(tree, "Meet A").props.disabled).toBe(false);

    gate.resolve();
    await flushEffects();
    expect(row(tree, "Meet C").props.isDownloaded).toBe(true);
    expect(rowPressable(tree, "Meet C").props.disabled).toBe(false);
    act(() => tree.unmount());
  });

  it("stops inspecting the old downloads when a new list replaces them", async () => {
    const first = deferred<number>();
    mockDownloadedMeets.add("Meet B");
    mockGetDownloadSyncTime.mockReturnValueOnce(first.promise);
    const tree = await mount();
    expect(mockGetDownloadSyncTime).toHaveBeenCalledTimes(1);

    mockDownloadedMeets.clear();
    mockMeets = MEETS.slice(0, 2);
    act(() => tree.update(<OfflineDataScreen />));
    await flushEffects();
    expect(row(tree, "Meet A").props.isDownloaded).toBe(false);
    expect(rowPressable(tree, "Meet A").props.disabled).toBe(false);

    first.resolve(SYNCED_AT);
    await flushEffects();
    expect(mockGetDownloadSyncTime).toHaveBeenCalledTimes(1);
    expect(row(tree, "Meet A").props.isDownloaded).toBe(false);
  });

  it("holds row taps and Refresh All until it knows what is downloaded", async () => {
    const gate = deferred();
    mockGetExplicitlyDownloadedMeetIds.mockImplementationOnce(async () => {
      await gate.promise;
      return new Set(mockDownloadedMeets);
    });
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<OfflineDataScreen />);
    });

    expect(row(tree, "Meet A").props.subtitle).toBe("Checking…");
    expect(rowPressable(tree, "Meet A").props.disabled).toBe(true);
    expect(headerItem("Refresh All Offline Data").disabled).toBe(true);
    await pressRow(tree, "Meet A");
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();

    gate.resolve();
    await flushEffects();
    expect(row(tree, "Meet A").props.isDownloaded).toBe(true);
    expect(rowPressable(tree, "Meet A").props.disabled).toBe(false);
    expect(headerItem("Refresh All Offline Data").disabled).toBe(false);
    act(() => tree.unmount());
  });

  it("lists the meets in the download window and every competition table", async () => {
    const tree = await mount();
    const titles = rows(tree).map((r) => r.props.title);
    expect(titles.slice(0, 2)).toEqual(["Meet A", "Meet B"]);
    expect(titles).not.toContain("Meet Far");
    expect(titles).toHaveLength(2 + 6);
    expect(row(tree, "Meet A").props.isDownloaded).toBe(true);
    expect(row(tree, "Meet B").props.isDownloaded).toBe(false);
    expect(row(tree, "A/B Standards").props.isDownloaded).toBe(true);
    act(() => tree.unmount());
  });

  it("uses the latest meet dates when the user confirms Refresh All", async () => {
    const tree = await mount();
    act(() => headerItem("Refresh All Offline Data").onPress());
    const confirm = lastAlertButtons().find((button) => button.text === "Refresh All")?.onPress;
    mockMeets = MEETS.map((meet) => meet.name === "Meet A" ? { ...meet, dates: { ...meet.dates, end: "2099-06-28" } } : meet);
    act(() => tree.update(<OfflineDataScreen />));
    await flushEffects();
    await act(async () => {
      await confirm?.();
    });
    expect(mockMarkMeetExplicitlyDownloaded).toHaveBeenCalledWith("Meet A", true, { endDate: "2099-06-28" });
    act(() => tree.unmount());
  });

  it("disables every row and both header actions while Refresh All runs, then re-enables them", async () => {
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(() => gate.promise);
    const tree = await mount();
    for (const r of rows(tree)) {
      expect(pressableIn(r).props.disabled).toBe(false);
    }

    act(() => headerItem("Refresh All Offline Data").onPress());
    await act(async () => {
      void lastAlertButtons().find((b) => b.text === "Refresh All")?.onPress?.();
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(mockPrefetchMeetData).toHaveBeenCalledWith("Meet A", { forceHistoryRefresh: true });
    for (const r of rows(tree)) {
      const pressable = pressableIn(r);
      expect(pressable.props.disabled).toBe(true);
      expect(pressable.props.accessibilityState).toEqual({ disabled: true });
    }
    expect(headerItem("Refresh All Offline Data").disabled).toBe(true);
    expect(headerItem("Delete All Offline Data").disabled).toBe(true);

    const alertsBefore = alertSpy.mock.calls.length;
    await pressRow(tree, "Meet B");
    await pressRow(tree, "A/B Standards");
    expect(alertSpy.mock.calls.length).toBe(alertsBefore);
    expect(mockPrefetchMeetData).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve();
    });
    await flushEffects();

    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Refresh Complete");
    for (const r of rows(tree)) {
      expect(pressableIn(r).props.disabled).toBe(false);
    }
    expect(headerItem("Refresh All Offline Data").disabled).toBe(false);
    act(() => tree.unmount());
  });

  it("a meet row downloads that meet and shows it downloaded", async () => {
    const tree = await mount();

    await pressRow(tree, "Meet B");

    expect(mockPrefetchMeetData.mock.calls).toEqual([["Meet B", undefined]]);
    expect(row(tree, "Meet B").props.isDownloaded).toBe(true);
    expect(row(tree, "Meet B").props.isDownloading).toBe(false);
    act(() => tree.unmount());
  });

  it("an incomplete download shows Retry, which finishes it without asking to remove it", async () => {
    mockSyncTime = null;
    mockPrefetchMeetData.mockImplementation(async () => {
      mockSyncTime = SYNCED_AT;
    });
    const tree = await mount();
    const texts = () => row(tree, "Meet A").findAllByType(Text).map((text) => text.props.children);
    expect(texts()).toEqual(["Meet A", "Download incomplete", "Retry"]);

    await pressLabelled(tree, "Meet A, Download incomplete, Retry");

    expect(mockPrefetchMeetData.mock.calls).toEqual([["Meet A", undefined]]);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(texts()).toEqual(["Meet A", expect.stringMatching(/^Last synced /)]);
    act(() => tree.unmount());
  });

  it("keeps Retry in place while it downloads, and names the connection and storage when it fails", async () => {
    mockSyncTime = null;
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(async () => {
      await gate.promise;
      throw new Error("SQLITE_FULL");
    });
    const tree = await mount();
    const texts = () => row(tree, "Meet A").findAllByType(Text).map((text) => text.props.children);

    await act(async () => {
      void labelled(tree, "Meet A, Download incomplete, Retry").props.onPress();
    });
    expect(texts()).toEqual(["Meet A", "Download incomplete", "Retry"]);
    expect(StyleSheet.flatten(row(tree, "Meet A").findAllByType(Text).at(-1)?.props.style)).toMatchObject({ opacity: 0.5 });
    await act(async () => gate.resolve());
    await flushEffects();

    expect(alertSpy.mock.calls.at(-1)).toEqual(["Download Failed", "Check your connection and available storage, then try again."]);
    expect(texts()).toEqual(["Meet A", "Download incomplete", "Retry"]);
    act(() => tree.unmount());
  });

  it("names Android's header buttons", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    const tree = await mount();
    const header = renderTree(mockScreenOptions.headerRight?.() ?? <Text>No header buttons</Text>);
    const names = header.root.findAll((node) => typeof node.props.onPress === "function" && typeof node.props.accessibilityLabel === "string").map((node) => node.props.accessibilityLabel);
    expect([...new Set(names)]).toEqual(["Refresh All Offline Data", "Delete All Offline Data"]);
    act(() => {
      header.unmount();
      tree.unmount();
    });
    platform.restore();
  });

  it("offers no Retry on a status it could not read", async () => {
    mockSyncTime = null;
    const tree = await mount();
    const texts = () => row(tree, "Meet A").findAllByType(Text).map((text) => text.props.children);
    expect(texts()).toContain("Retry");

    mockGetExplicitlyDownloadedMeetIds.mockRejectedValueOnce(new Error("storage unavailable"));
    await pressLabelled(tree, "Meet A, Download incomplete, Retry");

    expect(texts()).toEqual(["Meet A", "Couldn't read offline data"]);
    act(() => tree.unmount());

    mockGetDownloadSyncTime.mockRejectedValue(new Error("storage unavailable"));
    const reopened = await mount();
    expect(row(reopened, "Meet A").findAllByType(Text).map((text) => text.props.children)).toEqual(["Meet A", "Couldn't read offline data"]);
    act(() => reopened.unmount());
  });

  it("holds Retry and the removal of an incomplete download while it downloads and while Refresh All runs", async () => {
    mockSyncTime = null;
    const gate = deferred();
    mockPrefetchMeetData.mockImplementation(() => gate.promise);
    const tree = await mount();
    const areHeld = () => ["Meet A, Download incomplete, Retry", "Remove Meet A"].map((label) => labelled(tree, label).props.disabled);
    expect(areHeld()).toEqual([false, false]);

    await act(async () => {
      void labelled(tree, "Meet A, Download incomplete, Retry").props.onPress();
    });
    expect(areHeld()).toEqual([true, true]);
    expect(labelled(tree, "Meet A, Download incomplete, Retry").props.accessibilityState).toEqual({ disabled: true, busy: true });
    await act(async () => gate.resolve());
    await flushEffects();
    expect(areHeld()).toEqual([false, false]);

    const refreshGate = deferred();
    mockPrefetchMeetData.mockImplementation(() => refreshGate.promise);
    act(() => headerItem("Refresh All Offline Data").onPress());
    await act(async () => {
      void lastAlertButtons().find((b) => b.text === "Refresh All")?.onPress?.();
    });
    await flushEffects();
    expect(areHeld()).toEqual([true, true]);
    await act(async () => refreshGate.resolve());
    await flushEffects();
    act(() => tree.unmount());
  });

  it("an incomplete download can still be removed", async () => {
    mockSyncTime = null;
    const tree = await mount();

    await pressLabelled(tree, "Remove Meet A");
    expect(alertSpy.mock.calls.at(-1)?.[1]).toBe("Remove Meet A from this device?");
    await act(async () => {
      await lastAlertButtons().find((b) => b.text === "Remove")?.onPress?.();
    });
    await flushEffects();

    expect(mockClearMeetData.mock.calls.map(([meet]) => meet)).toEqual(["Meet A"]);
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("a downloaded row asks before removing, and removes only that meet", async () => {
    const tree = await mount();

    await pressRow(tree, "Meet A");
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe("Remove Download");
    expect(alertSpy.mock.calls.at(-1)?.[1]).toContain("Meet A");
    expect(mockClearMeetData).not.toHaveBeenCalled();

    await act(async () => {
      await lastAlertButtons().find((b) => b.text === "Remove")?.onPress?.();
    });
    await flushEffects();

    expect(mockClearMeetData.mock.calls).toEqual([["Meet A", undefined]]);
    expect(row(tree, "Meet A").props.isDownloaded).toBe(false);
    expect(row(tree, "Meet B").props.isDownloaded).toBe(false);
    act(() => tree.unmount());
  });

  it("a competition row downloads its own table", async () => {
    await AsyncStorage.removeItem(OFFLINE_CACHE_KEYS.standards);
    const tree = await mount();
    expect(row(tree, "A/B Standards").props.isDownloaded).toBe(false);

    await pressRow(tree, "A/B Standards");

    expect(mockDownloadStandards).toHaveBeenCalledTimes(1);
    expect(mockPrefetchMeetData).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("shows the paywall instead of any download action when not subscribed", async () => {
    mockIsSubscribed = false;
    mockPaywallProps.length = 0;
    const tree = await mount();
    expect(rows(tree)).toHaveLength(0);
    expect(JSON.stringify(tree.toJSON())).toContain("Paywall");
    expect(mockPaywallProps.at(-1)).toEqual({
      from: "/schedule-toolbar/offline-data",
      feature: "offline-data",
      inline: true,
    });
    act(() => tree.unmount());
  });

  it("says it can't confirm an unknown subscription instead of showing the paywall", async () => {
    mockIsSubscribed = null;
    mockPaywallProps.length = 0;
    const tree = await mount();
    expect(rows(tree)).toHaveLength(0);
    expect(mockPaywallProps).toEqual([]);
    expect(JSON.stringify(tree.toJSON())).toContain("Can't Confirm Your Subscription");
    act(() => tree.unmount());
  });

  it("keeps the rows mounted through a background subscription refresh", async () => {
    const tree = await mount();
    const before = rows(tree)[0];
    expect(before).toBeDefined();

    mockIsSubscriptionLoading = true;
    await act(async () => {
      tree.update(<OfflineDataScreen />);
    });

    expect(rows(tree)[0]).toBe(before);
    act(() => tree.unmount());
  });
});
