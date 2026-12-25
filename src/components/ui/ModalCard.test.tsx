import React from "react";
import { StyleSheet, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";

import { ModalCard } from "@/components/ui/ModalCard";
import { MODAL_CARD_MAX_WIDTH } from "@/constants/Layout";
import { renderTree } from "@/test-support/render";

jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual<object>("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 84, right: 0 }),
}));

function open(props: Partial<React.ComponentProps<typeof ModalCard>> = {}) {
  const onClose = jest.fn();
  const tree = renderTree(
    <ModalCard
      visible
      onClose={onClose}
      testID="card"
      {...props}
    >
      <Text>Content</Text>
    </ModalCard>,
  );
  return { tree, onClose };
}

const host = (tree: ReactTestRenderer, testID: string) =>
  tree.root.find((node) => typeof node.type === "string" && node.props.testID === testID);

const styleOf = (tree: ReactTestRenderer, testID: string) =>
  StyleSheet.flatten(host(tree, testID).props.style);

function tapBackdrop(tree: ReactTestRenderer) {
  const [backdrop] = tree.root.findAll(
    (node) => typeof node.type !== "string" && node.props.testID === "card-backdrop",
  );
  act(() => {
    backdrop?.props.onPress?.();
  });
}

it("caps the card's width, centers it and clears the iPhone Duo side band", () => {
  const { tree } = open();
  expect(styleOf(tree, "card")).toMatchObject({ width: "100%", maxWidth: MODAL_CARD_MAX_WIDTH });
  const { paddingLeft, paddingRight, alignItems, justifyContent } = styleOf(tree, "card-overlay");
  expect(paddingLeft).toBe(Number(paddingRight) + 84);
  expect({ alignItems, justifyContent }).toEqual({ alignItems: "center", justifyContent: "center" });
  act(() => tree.unmount());
});

it("sits a bottom card on the screen's edge, clear of the home indicator", () => {
  const { tree } = open({ placement: "bottom" });
  expect(styleOf(tree, "card-overlay")).toMatchObject({
    justifyContent: "flex-end",
    paddingLeft: 84,
    paddingRight: 0,
  });
  expect(styleOf(tree, "card")).toMatchObject({ maxWidth: MODAL_CARD_MAX_WIDTH, paddingBottom: 34 });
  act(() => tree.unmount());
});

it("closes from the backdrop, which screen readers skip", () => {
  const { tree, onClose } = open();
  expect(host(tree, "card-backdrop").props).toMatchObject({
    accessible: false,
    accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants",
  });
  tapBackdrop(tree);
  expect(onClose).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});

it("stays open when its backdrop does not close it", () => {
  const { tree, onClose } = open({ closeOnBackdrop: false });
  tapBackdrop(tree);
  expect(onClose).not.toHaveBeenCalled();
  act(() => tree.unmount());
});
