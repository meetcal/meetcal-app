import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import { act, create } from "react-test-renderer";

import WSORecordsScreen from "@/app/comp-data/wso-records";
import { LAST_WSO_STORAGE_KEY } from "@/lib/database/fetch-wso-records";

type FilterModalProps = { onApplyFilters: (filters: Record<string, string>) => void };
let mockModal: FilterModalProps | null = null;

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
