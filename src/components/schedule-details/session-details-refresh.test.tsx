import React from "react";
import { RefreshControl } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import SessionDetailsScreen from "@/app/shared-screens/schedule-details";
import type { SessionAthleteSelection } from "@/components/schedule-details/SessionAthletes";
import { showToast } from "@/components/ui/Toast";

const mockRefreshSchedule = jest.fn<Promise<void>, []>();
const mockRefreshAthletes = jest.fn<Promise<boolean>, []>();

jest.mock("@/components/ui/Toast", () => ({ showToast: jest.fn() }));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/components/schedule-details/HeaderSection", () => () => null);
const mockSessionAthletes = jest.fn((_props: { selection: SessionAthleteSelection | null }) => null);
jest.mock("@/components/schedule-details/SessionAthletes", () => ({
  __esModule: true,
  default: (props: { selection: SessionAthleteSelection | null }) => mockSessionAthletes(props),
}));
const mockAthletePane = jest.fn((_props: { athlete: { name: string } }) => null);
jest.mock("@/components/athlete-pane/AthletePane", () => ({
  AthletePane: (props: { athlete: { name: string } }) => mockAthletePane(props),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ selectedMeet: "Test Meet" }),
}));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));
const mockLayout = { showsPane: false, listWidth: 393 };
jest.mock("@/hooks/useScreenInsets", () => ({
  useScreenHorizontalInsets: () => ({}),
  useAthletePaneLayout: () => mockLayout,
}));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({
    meet: "Test Meet",
    sessionNumber: "4",
    platform: "Red",
    athleteName: mockAthleteName,
  }),
}));
jest.mock("@/hooks/useScheduleData", () => ({
  useScheduleData: () => ({ schedule: [], refreshSchedule: mockRefreshSchedule }),
}));
let mockAthletes: { memberId: string; name: string; entryTotal: number }[] = [];
let mockAthleteName: string | undefined;
jest.mock("@/hooks/useMeetAthletes", () => ({
  useSessionAthletes: () => ({
    athletes: mockAthletes,
    isLoading: false,
    isRefreshing: false,
    loadError: null,
    refreshError: null,
    refreshAthletes: mockRefreshAthletes,
  }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function render(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<SessionDetailsScreen />);
  });
  return tree;
}

const refreshControl = (tree: ReactTestRenderer) => tree.root.findByType(RefreshControl);

describe("session details pull-to-refresh", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRefreshSchedule.mockResolvedValue(undefined);
    mockRefreshAthletes.mockResolvedValue(true);
  });

  it("keeps the spinner up until the athletes refresh finishes", async () => {
    const athletes = deferred<boolean>();
    mockRefreshAthletes.mockReturnValue(athletes.promise);
    const tree = await render();

    let done!: Promise<void>;
    await act(async () => {
      done = refreshControl(tree).props.onRefresh();
    });
    expect(mockRefreshSchedule).toHaveBeenCalledTimes(1);
    expect(mockRefreshAthletes).toHaveBeenCalledTimes(1);
    expect(refreshControl(tree).props.refreshing).toBe(true);

    await act(async () => {
      athletes.resolve(true);
      await done;
    });
    expect(refreshControl(tree).props.refreshing).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("tells the user when the athletes refresh failed", async () => {
    mockRefreshAthletes.mockResolvedValue(false);
    const tree = await render();

    await act(async () => {
      await refreshControl(tree).props.onRefresh();
    });

    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(refreshControl(tree).props.refreshing).toBe(false);
    act(() => tree.unmount());
  });
});

describe("session details Atlas link", () => {
  it("follows the session's athletes for the session's meet", async () => {
    const tree = await render();

    expect(tree.root.findAllByProps({ testID: "atlas-hook-app_session_details" }).length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });
});

describe("session details beside an athlete pane", () => {
  const paneAthlete = () => mockAthletePane.mock.calls.at(-1)?.[0].athlete.name;
  const selection = () => mockSessionAthletes.mock.calls.at(-1)?.[0].selection;

  beforeEach(() => {
    jest.clearAllMocks();
    mockLayout.showsPane = true;
    mockAthleteName = undefined;
    mockAthletes = [
      { memberId: "1", name: "Low Entry", entryTotal: 150 },
      { memberId: "2", name: "Top Entry", entryTotal: 220 },
    ];
  });
  afterAll(() => {
    mockLayout.showsPane = false;
    mockAthletes = [];
  });

  it("opens on the top of the list, and follows a tapped athlete", async () => {
    const tree = await render();
    expect(paneAthlete()).toBe("Top Entry");
    act(() => selection()?.onSelect("1_Low Entry"));
    expect(paneAthlete()).toBe("Low Entry");
    expect(selection()?.selectedKey).toBe("1_Low Entry");
    act(() => tree.unmount());
  });

  it("opens on the athlete the link named", async () => {
    mockAthleteName = "Low Entry";
    const tree = await render();
    expect(paneAthlete()).toBe("Low Entry");
    act(() => tree.unmount());
  });

  it("gives the rows nothing to select on a phone", async () => {
    mockLayout.showsPane = false;
    const tree = await render();
    expect(mockAthletePane).not.toHaveBeenCalled();
    expect(selection()).toBeNull();
    act(() => tree.unmount());
  });
});
