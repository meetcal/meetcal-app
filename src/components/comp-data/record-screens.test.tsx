import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import React from "react";
import { act, create } from "react-test-renderer";

import RecordsScreen from "@/app/comp-data/records";
import WSORecordsScreen from "@/app/comp-data/wso-records";
import type { FilterSection } from "@/components/ui/filters";
import { LAST_WSO_STORAGE_KEY } from "@/lib/database/fetch-wso-records";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

type FilterModalProps = {
  onApplyFilters: (filters: Record<string, string>) => void;
  sections: (filters: Record<string, string>) => FilterSection[];
};
let mockModal: FilterModalProps | null = null;
let mockFederations: Effect.Effect<string[], Error> = Effect.succeed([]);
const mockAgeGroups = jest.fn((_federation: string) => Effect.succeed(["Senior", "Junior"]));

jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("@/components/ui/FilterBar", () => ({ FilterBar: () => null }));
jest.mock("@/components/comp-data/RecordsTable", () => ({ RecordsTable: () => null }));
jest.mock("@/components/ui/filters", () => ({
  GenericFilterModal: (props: FilterModalProps) => {
    mockModal = props;
    return null;
  },
}));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("@/hooks/useWSOAgeGroups", () => ({
  useWSOAgeGroups: () => ({ ageGroupsByWSO: {}, requestAgeGroups: jest.fn() }),
}));
jest.mock("@/lib/database/fetch-records", () => ({
  ...jest.requireActual("@/lib/database/fetch-records"),
  recordFederations: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").suspend(() => mockFederations),
  ageGroupsOfFederation: (federation: string) => mockAgeGroups(federation),
}));
jest.mock("@/hooks/useMutableResource", () => ({
  useMutableResource: ({ initialData }: { initialData: unknown }) => ({
    data: Array.isArray(initialData) ? ["Carolina", "Ohio", "Texas"] : initialData,
    isInitialLoading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

it("keeps the remembered WSO when it cannot be read, until the user picks another", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  await AsyncStorage.setItem(LAST_WSO_STORAGE_KEY, "Ohio");
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<WSORecordsScreen />);
  });
  expect(await AsyncStorage.getItem(LAST_WSO_STORAGE_KEY)).toBe("Ohio");

  await act(async () => mockModal?.onApplyFilters({ wso: "Texas", gender: "Men", ageGroup: "Senior" }));
  expect(await AsyncStorage.getItem(LAST_WSO_STORAGE_KEY)).toBe("Texas");
  act(() => tree.unmount());
  warn.mockRestore();
});

describe("the Records filter", () => {
  const optionsOf = (section: string, federation: string) =>
    mockModal?.sections({ federation }).find(({ id }) => id === section)?.options.map(({ value }) => value);

  it("offers every federation, and the age groups of the one picked", async () => {
    mockFederations = Effect.succeed(["USAW", "IWF"]);
    renderTree(<RecordsScreen />);
    await flushEffects();
    expect(optionsOf("federation", "USAW")).toEqual(["USAW", "IWF"]);

    act(() => void optionsOf("ageGroup", "IWF"));
    await flushEffects();
    expect(mockAgeGroups).toHaveBeenCalledWith("IWF");
    expect(optionsOf("ageGroup", "IWF")).toEqual(expect.arrayContaining(["Senior", "Junior"]));
  });

  it("keeps offering the default federation when the list cannot be read", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const down = new Error("down");
    mockFederations = Effect.fail(down);
    renderTree(<RecordsScreen />);
    await flushEffects();
    expect(optionsOf("federation", "USAW")).toEqual(["USAW"]);
    expect(error).toHaveBeenCalledWith("Failed to fetch record federations", down);
    error.mockRestore();
  });
});
