import { StartListAthleteRow } from "@/components/start-list/StartListAthleteRow";
import { ExpandedIdProvider } from "@/contexts/ExpandedIdContext";
import type { LiftResult } from "@/data/types/athletes";
import { itemAt } from "@/test-support/checked-access";
import React from "react";
import { act, create } from "react-test-renderer";

jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "dark" }) }));

const athlete = (name: string): LiftResult => ({
  memberId: name,
  name,
  age: 24,
  club: "Iron Harbor",
  gender: "Female",
  weightClass: "69",
  entryTotal: 220,
  adaptive: false,
});

it("shows the entry on one row and keeps a tapped athlete selected on a second tap", () => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(
      <ExpandedIdProvider>
        <StartListAthleteRow athlete={athlete("Anna")} currentTheme="dark" />
        <StartListAthleteRow athlete={athlete("Beth")} currentTheme="dark" />
      </ExpandedIdProvider>,
    );
  });
  const rows = () =>
    tree.root.findAll(
      (node) =>
        node.props.testID === "start-list-athlete-row" &&
        typeof node.props.onPress === "function" &&
        node.parent?.props.testID !== "start-list-athlete-row",
    );
  const tapBeth = () =>
    act(() => {
      itemAt(rows(), 1).props.onPress();
    });
  const selected = () => rows().map((row) => row.props.accessibilityState.selected);
  expect(JSON.stringify(tree.toJSON())).toContain("69kg • Age 24 • Iron Harbor");
  expect(selected()).toEqual([false, false]);

  tapBeth();
  tapBeth();
  expect(selected()).toEqual([false, true]);
  act(() => tree.unmount());
});
