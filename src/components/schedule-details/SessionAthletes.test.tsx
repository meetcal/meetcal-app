import * as Effect from "effect/Effect";
import React from "react";
import { StyleSheet } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import SessionAthletes from "@/components/schedule-details/SessionAthletes";
import type { LiftResult } from "@/data/types/athletes";
import type { UseMeetAthletesReturn } from "@/hooks/useMeetAthletes";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: false, hasChecked: true }) }));
let mockAccess = "denied";
jest.mock("@/hooks/useRequirePremium", () => ({
  useRequirePremium: () => ({
    requirePremium: jest.fn(),
    requireAuth: jest.fn(),
    access: mockAccess,
  }),
}));
jest.mock("@/components/schedule-details/sessionSort/SessionSortControl", () => () => null);
jest.mock("@/components/ui/Button", () => ({ Button: () => null }));
const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);
jest.mock("@/lib/athlete-bests", () => ({
  bestsLoaded: () => mockAttempted(async () => ({})),
  storedBestsFor: () => mockAttempted(async () => ({})),
}));

function state(overrides: Partial<UseMeetAthletesReturn> = {}): UseMeetAthletesReturn {
  return {
    athletes: [],
    isLoading: false,
    isRefreshing: false,
    loadError: null,
    refreshError: null,
    athletesRefreshed: Effect.succeed(true),
    refreshAthletes: jest.fn(),
    ...overrides,
  };
}

async function render(athletesState: UseMeetAthletesReturn): Promise<ReactTestRenderer> {
  const tree = renderTree(
    <SessionAthletes
      sessionNumber={4}
      platform="Red"
      meetId="Test Meet"
      athletesState={athletesState}
    />,
  );
  await flushEffects();
  return tree;
}

beforeEach(() => {
  mockAccess = "denied";
});

describe("SessionAthletes card", () => {
  it("keeps the card with an empty-state message when the session has no athletes", async () => {
    const tree = await render(state());
    expect(tree.root.findAllByProps({ testID: "session-athletes-empty" })).not.toHaveLength(0);
    act(() => tree.unmount());
  });

  it("renders nothing without a meet to ask about", async () => {
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(
        <SessionAthletes
          sessionNumber={4}
          platform="Red"
          meetId={"" as never}
          athletesState={state()}
        />,
      );
    });
    expect(tree.toJSON()).toBeNull();
    act(() => tree.unmount());
  });

  it("shows the load error, not the empty state, when the load failed", async () => {
    const tree = await render(state({ loadError: "Offline" }));
    expect(tree.root.findAllByProps({ testID: "session-athletes-load-error" })).not.toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "session-athletes-empty" })).toHaveLength(0);
    act(() => tree.unmount());
  });

  it("lists the athletes it is given", async () => {
    const athlete = {
      memberId: "1", name: "Jane Lifter", age: 25, club: "Club", gender: "Women",
      weightClass: "71kg", entryTotal: 200, adaptive: false,
      session: { number: 4, platform: "Red" },
    } as LiftResult;
    const tree = await render(state({ athletes: [athlete] }));
    const name = tree.root.find((node) => typeof node.type === "string" && node.props.children === "Jane Lifter");
    expect(StyleSheet.flatten(name.props.style)).toMatchObject({ flex: 1 });
    expect(tree.root.findAllByProps({ testID: "session-athletes-empty" })).toHaveLength(0);
    act(() => tree.unmount());
  });

  it("marks everything an entry does not say as missing", async () => {
    const athlete = {
      memberId: "1", name: "Jane Lifter", age: 0, club: "", gender: "Women",
      weightClass: "", entryTotal: 0, adaptive: false,
    } as LiftResult;
    const tree = await render(state({ athletes: [athlete] }));
    expect(JSON.stringify(tree.toJSON()).match(/"—"/g)).toHaveLength(4);
    act(() => tree.unmount());
  });

  it("opens results from a row's link on a phone, and by selecting the row beside a pane", async () => {
    mockAccess = "granted";
    const athlete = {
      memberId: "1", name: "Jane Lifter", age: 25, club: "Club", gender: "Women",
      weightClass: "71kg", entryTotal: 200, adaptive: false,
    } as LiftResult;
    const athletesState = state({ athletes: [athlete] });
    const phone = await render(athletesState);
    expect(JSON.stringify(phone.toJSON())).toContain("See All Meet Results");
    act(() => phone.unmount());

    const onSelect = jest.fn();
    let split!: ReactTestRenderer;
    await act(async () => {
      split = create(
        <SessionAthletes
          sessionNumber={4}
          platform="Red"
          meetId="Test Meet"
          athletesState={athletesState}
          selection={{ selectedKey: null, onSelect }}
        />,
      );
    });
    expect(JSON.stringify(split.toJSON())).not.toContain("See All Meet Results");
    const [row] = split.root.findAllByProps({ testID: "session-athlete-row" });
    act(() => {
      row?.props.onPress();
    });
    expect(onSelect).toHaveBeenCalledWith("1_Jane Lifter");
    act(() => split.unmount());
  });
});
