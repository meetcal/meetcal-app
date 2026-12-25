import React from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { act, create } from "react-test-renderer";
import FilterSheet from "@/components/ui/filters/FilterSheet.ios";
import { WindowInsetsProvider } from "@/contexts/WindowInsetsContext";

jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual<object>("react-native-safe-area-context"),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 84, right: 0 }),
}));

describe("FilterSheet (iOS)", () => {
  it("presents a native page sheet so swipe-down dismisses it", () => {
    const onClose = jest.fn();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <FilterSheet visible onClose={onClose} header={<Text>Club</Text>}>
          <Text>Body</Text>
        </FilterSheet>,
      );
    });

    const modal = tree.root.findByType(Modal);
    expect(modal.props.presentationStyle).toBe("pageSheet");
    expect(modal.props.transparent).toBeFalsy();

    act(() => {
      modal.props.onRequestClose();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain("Club");
    expect(json).toContain("Body");
  });

  it("keeps the sheet's content clear of the iPhone Duo side band", () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <FilterSheet visible onClose={jest.fn()} header={<Text>Club</Text>}>
          <Text>Body</Text>
        </FilterSheet>,
      );
    });

    const sheet = tree.root.findByType(Modal).findAllByType(View)[0];
    const style = StyleSheet.flatten(sheet?.props.style);
    expect({ left: style.paddingLeft, right: style.paddingRight }).toEqual({ left: 84, right: 0 });
  });
});

const AndroidFilterSheet = jest.requireActual<{ default: typeof FilterSheet }>(
  "@/components/ui/filters/FilterSheet.tsx",
).default;

describe("FilterSheet (Android)", () => {
  it("keeps the sheet below the window's top inset and off the side band", () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <WindowInsetsProvider value={{ top: 24, bottom: 0, left: 84, right: 0 }}>
          <AndroidFilterSheet visible onClose={jest.fn()} header={<Text>Club</Text>}>
            <Text>Body</Text>
          </AndroidFilterSheet>
        </WindowInsetsProvider>,
      );
    });

    const sheet = tree.root.findAll(
      (node) => StyleSheet.flatten(node.props.style)?.borderTopLeftRadius === 16,
    )[0];
    const style = StyleSheet.flatten(sheet?.props.style);
    expect({ left: style.left, right: style.right, top: style.top }).toEqual({ left: 84, right: 0, top: 34 });
  });
});
