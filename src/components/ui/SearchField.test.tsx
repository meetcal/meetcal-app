import React from "react";
import { TextInput } from "react-native";
import { act, create } from "react-test-renderer";

import { SearchField } from "@/components/ui/SearchField";
import { itemAt } from "@/test-support/checked-access";

function renderField(value: string, onChangeText = jest.fn()) {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(
      <SearchField value={value} onChangeText={onChangeText} placeholder="Search clubs..." />,
    );
  });
  return { tree, onChangeText };
}

const clearButtons = (tree: ReturnType<typeof create>) =>
  tree.root.findAll(
    ({ props }) =>
      props.accessibilityLabel === "Clear search" &&
      props.accessibilityRole === "button" &&
      typeof props.onPress === "function",
  );

it("empties the search from a button screen readers can name", () => {
  const { tree, onChangeText } = renderField("smith");
  act(() => {
    itemAt(clearButtons(tree), 0).props.onPress();
  });
  expect(onChangeText).toHaveBeenCalledWith("");
});

it("has nothing to clear while it is empty", () => {
  const { tree } = renderField("");
  expect(clearButtons(tree)).toHaveLength(0);
  expect(tree.root.findByType(TextInput).props.placeholder).toBe("Search clubs...");
});
