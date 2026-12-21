import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { DayView } from "@/components/schedule/DayView";
import type { Session } from "@/types/schedule";

jest.mock("@/components/schedule/SessionView", () => ({ SessionView: () => null }));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));
jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));

const SESSION: Session = {
  id: "session-1",
  number: 1,
  startTime: "9:00 AM",
  weighInTime: "7:00 AM",
  platforms: [],
};

function renderDay(sessions: Session[]): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <DayView
        day={{ date: "Dec 21", fullDate: "2026-12-21", sessions }}
        timeZone="CST"
        meet="Meet A"
        refreshing={false}
      />,
    );
  });
  return tree;
}

function dayListFooter(tree: ReactTestRenderer): unknown {
  return tree.root.find(
    (node) => typeof node.type !== "string" && node.props.testID === "schedule-day-list",
  ).props.ListFooterComponent;
}

describe("DayView Atlas link", () => {
  it("follows a day's sessions for the day's meet", () => {
    const tree = renderDay([SESSION]);

    expect(dayListFooter(tree)).toEqual(
      expect.objectContaining({
        props: expect.objectContaining({ surface: "app_meet_page", meetName: "Meet A" }),
      }),
    );
    act(() => tree.unmount());
  });

  it("is left out of a day with no sessions", () => {
    const tree = renderDay([]);

    expect(dayListFooter(tree)).toBeUndefined();
    act(() => tree.unmount());
  });
});
