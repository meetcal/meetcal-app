import React from "react";
import { act, create } from "react-test-renderer";
import WidgetSettingsScreen from "@/app/schedule-toolbar/widget-settings";
import { GenericFilterModal } from "@/components/ui/filters";
import { defaultWidgetSettings, syncDataWidgets, type WidgetSettings } from "@/utils/dataWidgets";
import type * as Effects from "@/lib/effects";
import type * as DataWidgets from "@/utils/dataWidgets";
import { itemAt } from "@/test-support/checked-access";

let mockSyncable = false;
const mockSave = jest.fn(async (_settings: WidgetSettings) => {});

jest.mock("@/components/ui/Button", () => ({ Button: () => null }));
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("@/components/ui/filters", () => ({ GenericFilterModal: () => null }));
jest.mock("@/hooks/useMutableResource", () => ({
  useMutableResource: ({ initialData }: { initialData: unknown }) => ({
    data: initialData, isInitialLoading: false, error: null,
  }),
}));
jest.mock("@/utils/dataWidgets", () => {
  const actual = jest.requireActual<typeof DataWidgets>("@/utils/dataWidgets");
  const { attempting } = jest.requireActual<typeof Effects>("@/lib/effects");
  return {
    ...actual,
    storedWidgetSettings: attempting(async () => actual.defaultWidgetSettings),
    widgetSettingsSaved: (settings: WidgetSettings) => attempting(() => mockSave(settings)),
    syncDataWidgets: jest.fn(),
    canSyncDataWidgets: () => mockSyncable,
  };
});

describe("widget settings commits", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSyncable = false;
  });

  it("continues saving after an earlier storage write rejects", async () => {
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    mockSave.mockRejectedValueOnce(new Error("Storage failed"));
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<WidgetSettingsScreen />); });
    mockSyncable = true;
    const apply = () => itemAt(tree.root.findAllByType(GenericFilterModal), 1).props.onApplyFilters;
    await act(async () => { apply()({ gender: "women", ageGroup: "senior" }); });
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(syncDataWidgets).toHaveBeenCalledTimes(1);
    await act(async () => { apply()({ gender: "men", ageGroup: "junior" }); });
    expect(mockSave).toHaveBeenCalledTimes(3);
    expect(mockSave).toHaveBeenLastCalledWith({
      ...defaultWidgetSettings,
      standards: { gender: "men", ageGroup: "junior" },
    });
    expect(syncDataWidgets).toHaveBeenCalledTimes(2);
    await act(async () => { tree.unmount(); });
    errorLog.mockRestore();
  });
  it("serializes overlapping filter changes before updating the native widgets", async () => {
    let releaseFirst!: () => void;
    mockSave.mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseFirst = resolve; }),
    );
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<WidgetSettingsScreen />); });
    mockSyncable = true;
    const standardsModal = () => itemAt(tree.root.findAllByType(GenericFilterModal), 1);
    await act(async () => {
      standardsModal().props.onApplyFilters({ gender: "women", ageGroup: "senior" });
    });
    await act(async () => {
      standardsModal().props.onApplyFilters({ gender: "men", ageGroup: "junior" });
    });
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(syncDataWidgets).not.toHaveBeenCalled();
    await act(async () => { releaseFirst(); });
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave).toHaveBeenLastCalledWith({
      ...defaultWidgetSettings,
      standards: { gender: "men", ageGroup: "junior" },
    });
    expect(syncDataWidgets).toHaveBeenCalledTimes(2);
    await act(async () => { tree.unmount(); });
  });
});
