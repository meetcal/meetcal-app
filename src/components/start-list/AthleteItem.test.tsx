import React, { useEffect, useState } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { AthleteBests, LiftResult } from "@/data/types/athletes";
import { startListAthleteKey } from "@/lib/start-list-utils";
import { ExpandedIdProvider } from "@/contexts/ExpandedIdContext";
import { LAST_YEAR_BESTS_FAILED_TEXT } from "@/hooks/useLastYearBests";
import { ActivityIndicator, StyleSheet } from "react-native";
import { AthleteItem, type AthleteRowProps } from "./AthleteItem";
import { loadBests } from "@/test-support/athlete-bests";
import { itemAt } from "@/test-support/checked-access";
import { renderTree } from "@/test-support/render";

jest.mock("@/lib/athlete-bests", () => jest.requireActual("@/test-support/athlete-bests"));
jest.mock("@/lib/start-list-utils", () => {
  const actual = jest.requireActual("@/lib/start-list-utils");
  return { ...actual, startListAthleteKey: jest.fn(actual.startListAthleteKey) };
});
jest.mock("@/hooks/useAuthGuard", () => ({
  useAuthGuard: () => {
    throw new Error("AthleteItem must not read app contexts");
  },
}));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => {
    throw new Error("AthleteItem must not read app contexts");
  },
}));
jest.mock("@/contexts/SubscriptionContext", () => ({
  useSubscription: () => {
    throw new Error("AthleteItem must not read app contexts");
  },
}));
jest.mock("@/contexts/ThemeContext", () => ({
  useTheme: () => {
    throw new Error("AthleteItem must not read app contexts");
  },
}));

const ATHLETE: LiftResult = {
  memberId: "123",
  name: "Jane Doe",
  age: 24,
  club: "Barbell Club",
  gender: "F",
  weightClass: "59",
  entryTotal: 180,
  adaptive: false,
  session: {
    number: 4,
    platform: "Red",
    date: "2026-06-20",
    startTime: "9:00 AM",
    weighInTime: "7:00 AM",
    displayDate: "Saturday",
  },
};

function makeProps(overrides: Partial<AthleteRowProps> = {}): AthleteRowProps {
  return {
    athlete: ATHLETE,
    router: { push: jest.fn() } as unknown as AthleteRowProps["router"],
    getSessionDetails: () => null,
    onExpand: undefined,
    currentTheme: "light",
    validMeet: "Test Meet",
    meetZone: { timeZoneIdentifier: "America/Denver", abbreviation: "MDT" },
    isSubscribed: false,
    onSeeAllResults: jest.fn(),
    ...overrides,
  };
}

let rerenderParent: () => void = () => {};

function findPressables(tree: ReturnType<typeof create>): ReactTestInstance[] {
  return tree.root.findAll(
    (node) =>
      typeof node.type !== "string" &&
      typeof node.props.onPress === "function" &&
      !(node.parent && node.parent.props.onPress === node.props.onPress),
  );
}

function Parent({ props }: { props: AthleteRowProps }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    rerenderParent = () => setTick((t) => t + 1);
  }, []);
  return (
    <ExpandedIdProvider>
      <AthleteItem {...props} />
    </ExpandedIdProvider>
  );
}

beforeAll(() => {
  const g = globalThis as unknown as {
    requestIdleCallback?: (cb: () => void) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  g.requestIdleCallback ??= (cb) => setTimeout(cb, 0) as unknown as number;
  g.cancelIdleCallback ??= (handle) => clearTimeout(handle);
});

beforeEach(() => {
  jest.mocked(startListAthleteKey).mockClear();
  loadBests.mockClear();
});

describe("AthleteItem", () => {
  it("does not re-render when the screen re-renders with the same props", () => {
    const props = makeProps();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Parent props={props} />);
    });
    expect(startListAthleteKey).toHaveBeenCalledTimes(1);

    act(() => {
      rerenderParent();
    });
    act(() => {
      rerenderParent();
    });
    expect(startListAthleteKey).toHaveBeenCalledTimes(1);

    act(() => {
      tree.unmount();
    });
  });

  it("gives the name the row's free width, so its last word is never cut", () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Parent props={makeProps()} />);
    });
    const name = tree.root.find((node) => typeof node.type === "string" && node.props.children === ATHLETE.name);
    expect(StyleSheet.flatten(name.props.style)).toMatchObject({ flex: 1 });
    act(() => tree.unmount());
  });

  it("reports its athlete, not a list position, when it expands", () => {
    jest.useFakeTimers();
    const onExpand = jest.fn();
    let tree!: ReturnType<typeof create>;
    try {
      act(() => {
        tree = create(<Parent props={makeProps({ onExpand })} />);
      });
      act(() => {
        itemAt(findPressables(tree), 0).props.onPress();
      });
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(onExpand).toHaveBeenCalledWith(startListAthleteKey(ATHLETE));
    } finally {
      act(() => {
        tree.unmount();
      });
      jest.useRealTimers();
    }
  });

  it("labels the session time with the meet's zone at the session's own date", async () => {
    const props = makeProps({
      meetZone: { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" },
      athlete: { ...ATHLETE, session: { ...ATHLETE.session!, date: "2026-11-02" } },
    });
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Parent props={props} />);
    });
    const nameRow = itemAt(findPressables(tree), 0);
    await act(async () => {
      nameRow.props.onPress();
    });

    expect(JSON.stringify(tree.toJSON())).toContain("9:00 AM EST");

    act(() => {
      tree.unmount();
    });
  });

  it("hands the results press to the screen's gate with the athlete name", async () => {
    const props = makeProps();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Parent props={props} />);
    });
    const nameRow = itemAt(findPressables(tree), 0);
    await act(async () => {
      nameRow.props.onPress();
    });

    const pressables = findPressables(tree);
    const resultsButton = itemAt(pressables, -1);
    act(() => {
      resultsButton.props.onPress();
    });

    expect(props.onSeeAllResults).toHaveBeenCalledTimes(1);
    expect(props.onSeeAllResults).toHaveBeenCalledWith({ name: "Jane Doe", membership: "123" });
    expect(props.router.push).not.toHaveBeenCalled();

    act(() => {
      tree.unmount();
    });
  });
});

function mountRow(props: AthleteRowProps) {
  return renderTree(<Parent props={props} />);
}

async function toggleRow(tree: ReturnType<typeof create>) {
  const nameRow = itemAt(findPressables(tree), 0);
  await act(async () => {
    nameRow.props.onPress();
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

const spinnerCount = (tree: ReturnType<typeof create>) =>
  tree.root.findAll((node) => node.type === ActivityIndicator).length;

describe("AthleteItem session link", () => {
  it("opens the session with the embedded meet-local fields and the meet", async () => {
    const props = makeProps();
    const tree = mountRow(props);
    await toggleRow(tree);

    const sessionLink = itemAt(findPressables(tree), 1);
    act(() => {
      sessionLink.props.onPress();
    });

    expect(props.router.push).toHaveBeenCalledWith({
      pathname: "/shared-screens/schedule-details",
      params: {
        id: "session-4-Red",
        sessionNumber: "4",
        platform: "Red",
        weightClass: "59",
        startTime: "9:00 AM",
        weighInTime: "7:00 AM",
        date: "2026-06-20",
        athleteName: "Jane Doe",
        athleteMemberId: "123",
        meet: "Test Meet",
      },
    });
    act(() => tree.unmount());
  });

  it("falls back to the schedule's platform start time and derives the weigh-in", async () => {
    const props = makeProps({
      athlete: {
        ...ATHLETE,
        session: { number: 4, platform: "Blue" },
      },
      getSessionDetails: () =>
        ({
          date: "2026-06-21",
          displayDate: "Sunday",
          startTime: "8:00 AM",
          weighInTime: "6:00 AM",
          platforms: [
            { platform: "Red", platformStartTime: "8:00 AM" },
            { platform: "Blue", platformStartTime: "1:00 PM" },
          ],
        }) as unknown as ReturnType<AthleteRowProps["getSessionDetails"]>,
    });
    const tree = mountRow(props);
    await toggleRow(tree);
    const sessionLink = itemAt(findPressables(tree), 1);
    act(() => {
      sessionLink.props.onPress();
    });

    expect(props.router.push).toHaveBeenCalledTimes(1);
    expect(itemAt(jest.mocked(props.router.push).mock.calls, 0)[0]).toMatchObject({
      params: { startTime: "1:00 PM", weighInTime: "11:00 AM", date: "2026-06-21" },
    });
    act(() => tree.unmount());
  });

  it("opens session details without a schedule row, sending only what is known", async () => {
    const props = makeProps({
      athlete: { ...ATHLETE, session: { number: 4, platform: "Blue" } },
      getSessionDetails: () => null,
    });
    const tree = mountRow(props);
    await toggleRow(tree);
    const sessionLink = itemAt(findPressables(tree), 1);
    act(() => {
      sessionLink.props.onPress();
    });

    expect(props.router.push).toHaveBeenCalledWith({
      pathname: "/shared-screens/schedule-details",
      params: {
        id: "session-4-Blue",
        sessionNumber: "4",
        platform: "Blue",
        athleteName: "Jane Doe",
        athleteMemberId: "123",
        weightClass: "59",
        meet: "Test Meet",
      },
    });
    act(() => tree.unmount());
  });

  it("sends the platform's published weigh-in", async () => {
    const props = makeProps({
      athlete: { ...ATHLETE, session: { number: 4, platform: "Blue" } },
      getSessionDetails: () => ({
        date: "2026-06-21",
        displayDate: "Sunday",
        startTime: "8:00 AM",
        weighInTime: "6:00 AM",
        platforms: [
          { platform: "Red", platformStartTime: "8:00 AM", platformWeighInTime: "6:00 AM" },
          { platform: "Blue", platformStartTime: "1:00 PM", platformWeighInTime: "10:30 AM" },
        ],
      }),
    });
    const tree = mountRow(props);
    await toggleRow(tree);
    const sessionLink = itemAt(findPressables(tree), 1);
    act(() => {
      sessionLink.props.onPress();
    });

    expect(itemAt(jest.mocked(props.router.push).mock.calls, 0)[0]).toMatchObject({
      params: { startTime: "1:00 PM", weighInTime: "10:30 AM", date: "2026-06-21" },
    });
    act(() => tree.unmount());
  });
});

describe("AthleteItem entry facts", () => {
  const expandedText = async (overrides: Partial<AthleteRowProps["athlete"]>) => {
    const tree = mountRow(makeProps({ athlete: { ...ATHLETE, ...overrides } }));
    await toggleRow(tree);
    const text = JSON.stringify(tree.toJSON());
    act(() => tree.unmount());
    return text;
  };

  it("writes the weight class with its unit", async () => {
    expect(await expandedText({ weightClass: "59" })).toContain('"59kg"');
  });

  it("marks everything the entry does not say as missing", async () => {
    const text = await expandedText({ club: "", weightClass: "", age: 0, entryTotal: 0 });
    expect(text.match(/"—"/g)).toHaveLength(4);
  });
});

describe("AthleteItem year bests", () => {
  it("stops the spinner and says so, without dashes, when the bests request fails", async () => {
    let rejectBests!: (error: Error) => void;
    loadBests
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectBests = reject)));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const tree = mountRow(makeProps({ isSubscribed: true }));
    await toggleRow(tree);
    await settle();
    expect(loadBests).toHaveBeenCalledTimes(1);
    expect(spinnerCount(tree)).toBe(1);

    await act(async () => {
      rejectBests(new Error("timeout"));
    });
    await settle();

    expect(loadBests).toHaveBeenCalledWith(["Jane Doe"]);
    expect(spinnerCount(tree)).toBe(0);
    const shown = JSON.stringify(tree.toJSON());
    expect(shown).toContain(LAST_YEAR_BESTS_FAILED_TEXT);
    expect(shown).not.toContain("—");
    warn.mockRestore();
    act(() => tree.unmount());
  });

  it("never shows a stale answer from a request started before the row was collapsed", async () => {
    let resolveFirst!: (value: Record<string, AthleteBests>) => void;
    loadBests
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockImplementationOnce(() => new Promise(() => {}));
    const tree = mountRow(makeProps({ isSubscribed: true }));

    await toggleRow(tree);
    await settle();
    await toggleRow(tree);
    await toggleRow(tree);
    await settle();
    expect(loadBests).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveFirst({ "Jane Doe": { snatch_best: 80, cj_best: 101, total: 181 } });
    });

    expect(spinnerCount(tree)).toBe(1);
    expect(JSON.stringify(tree.toJSON())).not.toContain("181kg");
    act(() => tree.unmount());
  });

  it("never shows the previous athlete's bests on a recycled row", async () => {
    loadBests
      .mockImplementationOnce(async () => ({ "Jane Doe": { snatch_best: 80, cj_best: 101, total: 181 } }))
      .mockImplementationOnce(() => new Promise(() => {}));
    const tree = mountRow(makeProps({ isSubscribed: true }));
    await toggleRow(tree);
    await settle();
    expect(JSON.stringify(tree.toJSON())).toContain("181kg");

    act(() => {
      tree.update(
        <Parent
          props={makeProps({
            isSubscribed: true,
            athlete: { ...ATHLETE, memberId: "456", name: "Chris Lee" },
          })}
        />,
      );
    });
    await toggleRow(tree);

    expect(JSON.stringify(tree.toJSON())).toContain("Chris Lee");
    expect(JSON.stringify(tree.toJSON())).not.toContain("181kg");
    expect(spinnerCount(tree)).toBe(1);
    act(() => tree.unmount());
  });

  it("does not request bests for a collapsed row", async () => {
    const tree = mountRow(makeProps({ isSubscribed: true }));
    await settle();
    expect(loadBests).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("does not request bests for a row that closes before it has finished opening", async () => {
    jest.useFakeTimers();
    try {
      const tree = mountRow(makeProps({ isSubscribed: true }));
      await toggleRow(tree);
      await toggleRow(tree);
      await act(() => jest.runAllTimersAsync());
      expect(loadBests).not.toHaveBeenCalled();
      act(() => tree.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not request bests for a non-subscriber, who is not shown them", async () => {
    const tree = mountRow(makeProps({ isSubscribed: false }));
    await toggleRow(tree);
    await settle();
    expect(loadBests).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
});
