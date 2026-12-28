import React from "react";
import { RefreshControl } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";

import SessionDetailsScreen from "@/app/shared-screens/schedule-details";
import type { SessionAthleteSelection } from "@/components/schedule-details/SessionAthletes";
import { showToast } from "@/lib/toast";
import { deferred, flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

const mockRefreshSchedule = jest.fn<Promise<void>, []>();
const mockRefreshAthletes = jest.fn<Promise<boolean>, []>();

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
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
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ selectedMeet: "Test Meet" }),
}));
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
  useScheduleData: () => ({ schedule: [], scheduleRefreshed: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockRefreshSchedule()) }),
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
    athletesRefreshed: jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockRefreshAthletes()),
  }),
}));

async function render(): Promise<ReactTestRenderer> {
  const tree = renderTree(<SessionDetailsScreen />);
  await flushEffects();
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

    await act(async () => {
      refreshControl(tree).props.onRefresh();
    });
    expect(mockRefreshSchedule).toHaveBeenCalledTimes(1);
    expect(mockRefreshAthletes).toHaveBeenCalledTimes(1);
    expect(refreshControl(tree).props.refreshing).toBe(true);

    await act(async () => {
      athletes.resolve(true);
    });
    expect(refreshControl(tree).props.refreshing).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("tells the user when the athletes refresh failed", async () => {
    mockRefreshAthletes.mockResolvedValue(false);
    const tree = await render();

    await act(async () => {
      refreshControl(tree).props.onRefresh();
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
