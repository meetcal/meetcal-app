import React from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";

import WidgetSettingsScreen from "@/app/schedule-toolbar/widget-settings";
import { EmptyState } from "@/components/ui/EmptyState";
import type * as Effects from "@/lib/effects";
import { showToast } from "@/lib/toast";
import {
  defaultWidgetSettings,
  syncDataWidgets,
  type WidgetSettings,
} from "@/utils/dataWidgets";
import { itemAt } from "@/test-support/checked-access";
import { deferred, flushEffects, flushPromises } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

type ResourceState = {
  data: unknown;
  isInitialLoading: boolean;
  error: string | null;
};

const mockLoaded: Record<string, ResourceState> = {
  totals: {
    data: { Nationals: { Senior: { Men: { "89": 300 } } } },
    isInitialLoading: false,
    error: null,
  },
  standards: {
    data: {
      u15: { men: [], women: [] },
      youth: { men: [], women: [] },
      junior: { men: [], women: [] },
      senior: { men: [{ weightClass: "89", a: 330, b: 310 }], women: [] },
    },
    isInitialLoading: false,
    error: null,
  },
  rankings: {
    data: [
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
    ],
    isInitialLoading: false,
    error: null,
  },
};

let mockResources: Record<string, ResourceState> = mockLoaded;
const mockRefresh = jest.fn();
let mockGateProps: { from?: string; feature?: string } | null = null;
let mockModals: { onApplyFilters: (filters: Record<string, string>) => void }[] = [];

const storedSettings: WidgetSettings = {
  ...defaultWidgetSettings,
  intlRankings: { meet: "Worlds", ageCategory: "Senior", gender: "Men" },
};

const mockLoad = jest.fn<Promise<WidgetSettings>, []>();
const mockSave = jest.fn(async (_settings: WidgetSettings) => {});

jest.mock("@/components/ui/Button", () => ({ Button: () => null }));
jest.mock("@/components/ui/SubscriptionGate", () => ({
  SubscriptionGate: ({
    children,
    from,
    feature,
  }: {
    children: React.ReactNode;
    from?: string;
    feature?: string;
  }) => {
    mockGateProps = { from, feature };
    return children;
  },
}));
jest.mock("@/hooks/useMutableResource", () => ({
  useMutableResource: ({ resource }: { resource: { id: string } }) => ({
    ...mockResources[resource.id],
    refresh: () => mockRefresh(resource.id),
  }),
}));
jest.mock("@/lib/database/fetch-qualifying-totals", () => ({
  ...jest.requireActual("@/lib/database/fetch-qualifying-totals"),
  qualifyingTotalsResource: { id: "totals" },
}));
jest.mock("@/lib/database/fetch-standards", () => ({
  standardsResource: { id: "standards" },
}));
jest.mock("@/lib/database/fetchIntlRankings", () => ({
  intlRankingsResource: { id: "rankings" },
}));
jest.mock("@/utils/dataWidgets", () => ({
  ...jest.requireActual("@/utils/dataWidgets"),
  storedWidgetSettings: jest.requireActual<typeof Effects>("@/lib/effects").attempting(() => mockLoad()),
  widgetSettingsSaved: (settings: WidgetSettings) =>
    jest.requireActual<typeof Effects>("@/lib/effects").attempting(() => mockSave(settings)),
  syncDataWidgets: jest.fn(),
}));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/components/ui/filters", () => ({
  GenericFilterModal: (props: {
    onApplyFilters: (filters: Record<string, string>) => void;
  }) => {
    mockModals.push(props);
    return null;
  },
}));
jest.mock("@/hooks/useScreenInsets", () => ({
  useScreenHorizontalInsets: () => ({}),
}));
jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));

async function render(): Promise<ReactTestRenderer> {
  const tree = renderTree(<WidgetSettingsScreen />);
  await flushEffects();
  return tree;
}

function updateButton(tree: ReactTestRenderer) {
  return itemAt(
    tree.root.findAll(
      (node) =>
        typeof node.props.onPress === "function" &&
        node.findAll((child) => child.props.children === "Update Widgets").length > 0,
    ),
    -1,
  );
}

async function pressRetry(tree: ReactTestRenderer) {
  const { actionLabel, onActionPress } = tree.root.findByType(EmptyState).props;
  expect(actionLabel).toBe("Retry");
  await act(async () => onActionPress());
}

async function applyQualifyingTotals(filters: Record<string, string>) {
  await act(async () => {
    itemAt(mockModals, -3).onApplyFilters(filters);
  });
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockResources = mockLoaded;
  mockGateProps = null;
  mockModals = [];
  mockLoad.mockResolvedValue(storedSettings);
});

it("is behind the subscription gate, returning here after the paywall", async () => {
  const tree = await render();
  expect(mockGateProps).toEqual({
    from: "/schedule-toolbar/widget-settings",
    feature: "widget-settings",
  });
  act(() => tree.unmount());
});

it("writes the widgets when the data loaded", async () => {
  const tree = await render();
  expect(syncDataWidgets).toHaveBeenCalledTimes(1);

  await applyQualifyingTotals({ event: "Nationals", gender: "Men", ageGroup: "Senior" });
  expect(updateButton(tree).props.disabled).toBe(false);
  act(() => tree.unmount());
});

describe("when the widget data failed to load", () => {
  beforeEach(() => {
    mockResources = {
      ...mockLoaded,
      totals: { data: {}, isInitialLoading: false, error: "TypeError: Network request failed" },
    };
  });

  it("disables Update Widgets and says why in plain words", async () => {
    const tree = await render();
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain("Something went wrong while loading.");
    expect(text).not.toContain("TypeError");
    expect(updateButton(tree).props.disabled).toBe(true);
    act(() => tree.unmount());
  });

  it("offers Retry, which reads only what failed", async () => {
    const tree = await render();
    await pressRetry(tree);
    expect(mockRefresh.mock.calls).toEqual([["totals"]]);
    act(() => tree.unmount());
  });

  it("shows only the loading row while a retry runs", async () => {
    mockResources = {
      ...mockLoaded,
      totals: { data: {}, isInitialLoading: true, error: "TypeError: Network request failed" },
    };
    const tree = await render();
    expect(JSON.stringify(tree.toJSON())).toContain("Loading widget data");
    expect(tree.root.findAllByType(EmptyState)).toHaveLength(0);
    act(() => tree.unmount());
  });

  it("saves applied filters without blanking the widgets, and says why", async () => {
    const tree = await render();
    await applyQualifyingTotals({ event: "Nationals", gender: "Women", ageGroup: "Junior" });

    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({
        qualifyingTotals: { event: "Nationals", gender: "Women", ageGroup: "Junior" },
      }),
    );
    expect(syncDataWidgets).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info", message: expect.stringMatching(/once the widget data loads/) }),
    );
    expect(showToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    act(() => tree.unmount());
  });
});

it("never writes over the stored choices while they cannot be read, and loads them on Retry", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  mockLoad.mockRejectedValueOnce(new Error("disk"));
  const tree = await render();
  expect(mockSave).not.toHaveBeenCalled();
  expect(syncDataWidgets).not.toHaveBeenCalled();
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain("Widget Settings");
  expect(text).not.toContain("Update Widgets");

  await pressRetry(tree);
  expect(tree.root.findAllByType(EmptyState)).toHaveLength(0);
  expect(mockSave).toHaveBeenCalledWith(storedSettings);
  act(() => tree.unmount());
  error.mockRestore();
});

it("says a failed save failed only when the person asked for it", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const refusal = new Error("disk full");
  mockSave.mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal);
  const tree = await render();
  expect(error).toHaveBeenCalledWith("Failed to save widget settings", refusal);
  expect(showToast).not.toHaveBeenCalled();

  await act(async () => updateButton(tree).props.onPress());
  expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Failed to save widget settings. Please try again." });
  expect(updateButton(tree).props.disabled).toBe(false);

  await act(async () => updateButton(tree).props.onPress());
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" }));
  act(() => tree.unmount());
  error.mockRestore();
});

it("says so when the phone refuses the widget write, and lets the person try again", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const refusal = new Error("no app group");
  const tree = await render();
  jest.mocked(syncDataWidgets).mockImplementationOnce(() => {
    throw refusal;
  });
  await act(async () => updateButton(tree).props.onPress());
  expect(error).toHaveBeenCalledWith("Failed to save widget settings", refusal);
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  expect(updateButton(tree).props.disabled).toBe(false);
  act(() => tree.unmount());
  error.mockRestore();
});

it("finishes a save after the screen closes", async () => {
  const tree = await render();
  jest.mocked(syncDataWidgets).mockClear();
  const save = deferred();
  mockSave.mockReturnValueOnce(save.promise);
  await applyQualifyingTotals({ event: "Nationals", gender: "Men", ageGroup: "Senior" });
  act(() => tree.unmount());
  save.resolve();
  await flushPromises();
  expect(syncDataWidgets).toHaveBeenCalledTimes(1);
});

it("does not write widgets from data that is still loading", async () => {
  mockResources = {
    ...mockLoaded,
    rankings: { data: [], isInitialLoading: true, error: null },
  };
  const tree = await render();
  await applyQualifyingTotals({ event: "Nationals", gender: "Women", ageGroup: "Senior" });

  expect(mockSave).toHaveBeenCalled();
  expect(syncDataWidgets).not.toHaveBeenCalled();
  expect(updateButton(tree).props.disabled).toBe(true);
  act(() => tree.unmount());
});
