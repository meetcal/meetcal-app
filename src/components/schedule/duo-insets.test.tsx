import React from "react";
import { Modal, StyleSheet, View } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { ScheduleSkeleton } from "@/components/schedule/ScheduleSkeleton";
import type { SessionSortControlProps } from "@/components/schedule-details/sessionSort/types";
import { itemAt } from "@/test-support/checked-access";
import { renderTree } from "@/test-support/render";

void [Modal, View];

jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual<object>("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 84, right: 0 }),
}));

function horizontalPadding(tree: ReactTestRenderer, testID: string) {
  const node = tree.root.find((n) => typeof n.type === "string" && n.props.testID === testID);
  const style = StyleSheet.flatten(node.props.style) as {
    paddingLeft?: number;
    paddingRight?: number;
  };
  return { left: style.paddingLeft, right: style.paddingRight };
}

function render(element: React.ReactElement): ReactTestRenderer {
  return renderTree(element);
}

function paddingOf(tree: ReactTestRenderer) {
  const node = itemAt(tree.root.findAll((n) => typeof n.type === "string"), 0);
  const style = StyleSheet.flatten(node.props.style) as {
    paddingLeft?: number;
    paddingRight?: number;
  };
  return { left: style.paddingLeft, right: style.paddingRight };
}

describe("iPhone Duo side band", () => {
  it("pads the schedule skeleton like the screen it stands in for", () => {
    const tree = render(<ScheduleSkeleton />);
    expect(paddingOf(tree)).toEqual({ left: 84, right: 0 });
    act(() => tree.unmount());
  });

  it("insets the session sort picker (the Modal one; iOS uses a native UIMenu)", () => {
    const { default: SessionSortControl } = jest.requireActual<{
      default: React.FC<SessionSortControlProps>;
    }>("@/components/schedule-details/sessionSort/SessionSortControl.tsx");
    const tree = render(
      <SessionSortControl
        isSubscribed
        sortLabel="Entry Total"
        sortKey="entryTotal"
        sortDirection="desc"
        sortOptions={[{ label: "Entry Total", key: "entryTotal", direction: "desc" }]}
        onSelect={jest.fn()}
        onLockedPress={jest.fn()}
      />,
    );
    const button = itemAt(tree.root.findAll(
      (n) => n.props?.accessibilityLabel === "Sort athletes" && typeof n.props.onPress === "function",
    ), 0);
    act(() => {
      button.props.onPress();
    });
    expect(horizontalPadding(tree, "session-sort-backdrop")).toEqual({ left: 20 + 84, right: 20 });
    act(() => tree.unmount());
  });
});
