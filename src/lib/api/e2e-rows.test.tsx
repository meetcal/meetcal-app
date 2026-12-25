import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { type ComponentType } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import AdaptiveRecordsScreen from "@/app/comp-data/adap-records";
import NationalRankingsScreen from "@/app/comp-data/national-rankings";
import QualifyingTotalsScreen from "@/app/comp-data/new-qualifying-totals";
import NewStandardsScreen from "@/app/comp-data/new-standards";
import IntlRankingsScreen from "@/app/comp-data/rankings";
import RecordsScreen from "@/app/comp-data/records";
import WSORecordsScreen from "@/app/comp-data/wso-records";
import { setAccessPassSource } from "@/lib/api/premium-queries";
import { fetchApiStandardsTagged } from "@/lib/api/reference-api";
import { clearHttpValidatorCache } from "@/lib/api/revalidated-reads";
import { setApiTransportForTests, type ApiCall } from "@/lib/api/transport";
import { isMaestroE2E } from "@/lib/e2e";

jest.mock("@/lib/e2e", () => ({ isMaestroE2E: jest.fn(() => true) }));
jest.mock("@/lib/networkUtils", () => ({
  isNetworkAvailable: async () => true,
  subscribeToNetworkChanges: () => () => {},
}));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => ({ isSubscribed: true, isLoading: false }),
}));
jest.mock("@/app/shared-screens/paywall", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/ui/Button", () => ({ Button: () => null }));
jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/components/ui/filters", () => ({ GenericFilterModal: () => null }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({}),
  usePathname: () => "/comp-data",
}));
jest.mock("@shopify/flash-list", () => ({ FlashList: () => null }));

const SCREENS: [string, ComponentType][] = [
  ["National & World Records", RecordsScreen],
  ["WSO Records", WSORecordsScreen],
  ["Adaptive American Records", AdaptiveRecordsScreen],
  ["National Rankings", NationalRankingsScreen],
  ["Qualifying Totals", QualifyingTotalsScreen],
  ["A/B Standards", NewStandardsScreen],
  ["International Rankings", IntlRankingsScreen],
];

const sent: ApiCall[] = [];

beforeEach(async () => {
  sent.length = 0;
  jest.mocked(isMaestroE2E).mockReturnValue(true);
  await AsyncStorage.clear();
  clearHttpValidatorCache();
  setAccessPassSource(null);
  setApiTransportForTests(async (call) => {
    sent.push(call);
    return Date.now();
  });
});

afterEach(() => {
  setApiTransportForTests(null);
});

async function tableState(Screen: ComponentType): Promise<string[]> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<Screen />);
  });
  for (let turn = 0; turn < 10; turn += 1) {
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
  }
  const states = tree.root
    .findAll((node) => typeof node.type === "string" && String(node.props.testID).startsWith("data-table-"))
    .map((node) => String(node.props.testID));
  await act(async () => tree.unmount());
  return states;
}

describe("the rows the Maestro competition-data flow sees", () => {
  it.each(SCREENS)("fill %s with its default filters, without asking the server", async (_title, Screen) => {
    expect(await tableState(Screen)).toEqual(["data-table-rows"]);
    expect(sent.filter((call) => call.fn.startsWith("reference:"))).toEqual([]);
  });

  it.each(SCREENS)("leave %s on its error for a subscriber with no pass outside an E2E build", async (_title, Screen) => {
    jest.mocked(isMaestroE2E).mockReturnValue(false);
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await tableState(Screen)).toEqual(["data-table-error"]);
    error.mockRestore();
  });

  it("are never used by a release build, even one built with the switch", async () => {
    const { isMaestroE2E: realIsMaestroE2E } = jest.requireActual<typeof import("@/lib/e2e")>("@/lib/e2e");
    const flags = globalThis as { __DEV__?: boolean };
    process.env.EXPO_PUBLIC_MAESTRO_E2E = "1";
    try {
      expect(realIsMaestroE2E()).toBe(true);
      flags.__DEV__ = false;
      expect(realIsMaestroE2E()).toBe(false);
      jest.mocked(isMaestroE2E).mockImplementation(realIsMaestroE2E);
      await expect(fetchApiStandardsTagged(null)).rejects.toMatchObject({ status: 401 });
    } finally {
      flags.__DEV__ = true;
      delete process.env.EXPO_PUBLIC_MAESTRO_E2E;
    }
  });
});
