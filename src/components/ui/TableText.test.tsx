import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { StyleSheet, Text } from "react-native";
import { TableName, TableValue } from "@/components/ui/TableText";

void StyleSheet;

function textProps(element: React.ReactElement): React.ComponentProps<typeof Text> {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(element);
  });
  const { props } = tree.root.findByType(Text);
  act(() => tree.unmount());
  return props as React.ComponentProps<typeof Text>;
}

describe("table text at the largest text sizes", () => {
  it("shrinks a value to its column instead of breaking it over two lines", () => {
    expect(textProps(<TableValue>120kg</TableValue>)).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
  });

  it("wraps a name, and stops growing before a surname outgrows its column", () => {
    const props = textProps(<TableName>Jane Doe</TableName>);
    expect(props.numberOfLines).toBeUndefined();
    expect(props.maxFontSizeMultiplier).toBeLessThan(2);
  });
});
