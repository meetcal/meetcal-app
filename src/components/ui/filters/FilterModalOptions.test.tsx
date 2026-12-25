import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ReactTestRenderer } from "react-test-renderer";
import FilterModalOptions from "@/components/ui/filters/FilterModalOptions";
import { renderTree } from "@/test-support/render";

void [Pressable, ScrollView, StyleSheet, Text, View];

function render(options: React.ComponentProps<typeof FilterModalOptions>["options"]) {
  return renderTree(
    <FilterModalOptions
      options={options}
      selectedValue=""
      onSelect={jest.fn()}
      maxHeight={300}
    />,
  );
}

function texts(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAllByType(Text)
    .map((node) => [node.props.children].flat().join(""))
    .filter((text) => text.length > 0);
}

describe("FilterModalOptions", () => {
  it("heads each run of options that share a group, once", () => {
    const tree = render([
      { value: "a", label: "Open Men's 85kg", group: "Current Classes" },
      { value: "b", label: "Open Men's 95kg", group: "Current Classes" },
      { value: "c", label: "Open Men's 88kg", group: "2025 Classes" },
    ]);
    expect(texts(tree)).toEqual([
      "Current Classes",
      "Open Men's 85kg",
      "Open Men's 95kg",
      "2025 Classes",
      "Open Men's 88kg",
    ]);
    expect(tree.root.findAll((node) => node.props.accessibilityRole === "header" && node.type === View)).toHaveLength(2);
  });

  it("adds no heading to options without a group", () => {
    const tree = render([
      { value: "a", label: "Men" },
      { value: "b", label: "Women" },
    ]);
    expect(texts(tree)).toEqual(["Men", "Women"]);
  });
});
