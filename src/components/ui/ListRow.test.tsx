import React from "react";
import { ActivityIndicator } from "react-native";
import type { ReactTestRenderer } from "react-test-renderer";

import { ListRow, type ListRowProps } from "@/components/ui/ListRow";
import { renderTree } from "@/test-support/render";

const renderRow = (props: Partial<ListRowProps> = {}) =>
  renderTree(
    <ListRow
      testID="row"
      label="Clear Cache"
      onPress={jest.fn()}
      {...props}
    />,
  );

const rowProps = (tree: ReactTestRenderer) =>
  tree.root.find((node) => typeof node.type === "string" && node.props.testID === "row").props;

it("is a button that says what it is and shows its detail and value", () => {
  const tree = renderRow({ detail: "Set filters", value: "Work" });
  expect(rowProps(tree)).toMatchObject({
    accessibilityRole: "button",
    accessibilityState: { disabled: false, busy: false },
  });
  const shown = JSON.stringify(tree.toJSON());
  for (const text of ["Clear Cache", "Set filters", "Work"]) expect(shown).toContain(text);
});

it("replaces a locked row's detail with what unlocks it", () => {
  const shown = JSON.stringify(renderRow({ detail: "Export a file", locked: true }).toJSON());
  expect(shown).toContain("Premium feature");
  expect(shown).not.toContain("Export a file");
});

it("spins and refuses a second press while it works", () => {
  const tree = renderRow({ busy: true });
  expect(rowProps(tree).accessibilityState).toEqual({ disabled: true, busy: true });
  expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(1);
});
