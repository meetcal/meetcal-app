import React from "react";
import { act, create } from "react-test-renderer";

import AdaptiveRecordsScreen from "@/app/comp-data/adap-records";
import ClubsListScreen from "@/app/comp-data/club-results/clubs-list";
import ClubMeetsListScreen from "@/app/comp-data/club-results/meets-list";
import ClubMeetResultsScreen from "@/app/comp-data/club-results/results";
import NationalRankingsScreen from "@/app/comp-data/national-rankings";
import QualifyingTotalsScreen from "@/app/comp-data/new-qualifying-totals";
import StandardsScreen from "@/app/comp-data/new-standards";
import IntlRankingsScreen from "@/app/comp-data/rankings";
import RecordsScreen from "@/app/comp-data/records";
import WSORecordsScreen from "@/app/comp-data/wso-records";

const RAW_ERROR = "TypeError: Network request failed";
let mockIsOffline = false;
const mockRefresh = jest.fn(async () => true);

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ club: "Barbell Club", meet: "Nationals" }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@shopify/flash-list", () => ({ FlashList: () => null }));
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
const mockButton = jest.fn((_props: { title: string; onPress: () => void }) => null);
jest.mock("@/components/ui/Button", () => ({
  Button: (props: { title: string; onPress: () => void }) => mockButton(props),
}));
jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/components/ui/FilterBar", () => ({ FilterBar: () => null }));
jest.mock("@/components/ui/filters", () => ({ GenericFilterModal: () => null }));
jest.mock("@/components/ui/Toast", () => ({ showToast: jest.fn() }));
jest.mock("@/components/club-results/ClubRecapTopBar", () => ({ ClubRecapTopBar: () => null }));
jest.mock("@/components/club-results/RecapPreviewModal", () => ({ RecapPreviewModal: () => null }));
jest.mock("@/components/club-results/ShareableRecapView", () => ({ ShareableRecapView: () => null }));
jest.mock("@/hooks/useRecapEntryAnimation", () => ({ useRecapEntryAnimation: () => ({}) }));
jest.mock("@/lib/share-image", () => ({ viewCaptured: jest.fn(), imageFileShared: jest.fn() }));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: mockIsOffline, hasChecked: true }) }));
jest.mock("@/hooks/useAgeGroupsByKey", () => ({
  useAgeGroupsByKey: () => ({ ageGroupsByKey: {}, requestAgeGroups: jest.fn() }),
}));
jest.mock("@/lib/database/fetch-records", () => ({
  ...jest.requireActual("@/lib/database/fetch-records"),
  recordFederations: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(async () => ["USAW"]),
}));
jest.mock("@/hooks/useMutableResource", () => ({
  useMutableResource: ({ initialData }: { initialData: unknown }) => ({
    data: initialData,
    isInitialLoading: false,
    error: "TypeError: Network request failed",
    refresh: mockRefresh,
  }),
}));

async function shownText(Screen: React.ComponentType): Promise<string> {
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<Screen />);
  });
  const text = JSON.stringify(tree.toJSON());
  act(() => tree.unmount());
  return text;
}

describe.each<[string, string, React.ComponentType]>([
  ["Club List", "club list", ClubsListScreen],
  ["Meet List", "meet list", ClubMeetsListScreen],
  ["Meet Recap", "meet recap", ClubMeetResultsScreen],
  ["Adaptive Records Table", "adaptive records table", AdaptiveRecordsScreen],
  ["Records Table", "records table", RecordsScreen],
  ["WSO Records Table", "WSO records table", WSORecordsScreen],
  ["Rankings Table", "rankings table", IntlRankingsScreen],
  ["Rankings Table", "rankings table", NationalRankingsScreen],
  ["Standards Table", "standards table", StandardsScreen],
  ["Qualifying Totals Table", "qualifying totals table", QualifyingTotalsScreen],
])("the %s when its load failed", (name, inSentence, Screen) => {
  it("says so in plain words, never the error's own text", async () => {
    mockIsOffline = false;
    const text = await shownText(Screen);
    expect(text).toContain(`Couldn't Load the ${name}`);
    expect(text).not.toContain(RAW_ERROR);
  });

  it("loads again when Retry is pressed", async () => {
    mockIsOffline = false;
    mockButton.mockClear();
    mockRefresh.mockClear();
    await shownText(Screen);
    const retry = mockButton.mock.calls.map(([props]) => props).find(({ title }) => title === "Retry");
    retry?.onPress();
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("names being offline as the reason when it is", async () => {
    mockIsOffline = true;
    const text = await shownText(Screen);
    expect(text).toContain("You're Offline");
    expect(text).toContain(`The ${inSentence} isn't saved on this device yet.`);
    expect(text).not.toContain(RAW_ERROR);
  });
});
