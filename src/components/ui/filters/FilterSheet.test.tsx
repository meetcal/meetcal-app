import React from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { act, create } from "react-test-renderer";
import { showToast, ToastHost } from "@/components/ui/Toast";
import FilterSheet from "@/components/ui/filters/FilterSheet.ios";

jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/lib/haptics", () => ({ successNotification: jest.fn(), errorNotification: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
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
  it("offsets the sheet from the side band rather than running under it", () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <AndroidFilterSheet visible onClose={jest.fn()} header={<Text>Club</Text>}>
          <Text>Body</Text>
        </AndroidFilterSheet>,
      );
    });

    const sheet = tree.root.findAll(
      (node) => StyleSheet.flatten(node.props.style)?.borderTopLeftRadius === 16,
    )[0];
    const style = StyleSheet.flatten(sheet?.props.style);
    expect({ left: style.left, right: style.right }).toEqual({ left: 84, right: 0 });
  });
});

describe.each([
  ["iOS", FilterSheet],
  ["Android", AndroidFilterSheet],
])("a message raised while the %s sheet is open", (_, Sheet) => {
  it("shows on the sheet, not behind it", () => {
    jest.useFakeTimers();
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <>
          <ToastHost />
          <Sheet visible onClose={jest.fn()}>
            <Text>Body</Text>
          </Sheet>
        </>,
      );
    });
    act(() => showToast({ type: "error", message: "Couldn't save your starred clubs. Please try again." }));

    const messages = (root: typeof tree.root) => root.findAll((node) => typeof node.type === "string" && node.props?.accessibilityRole === "alert");
    expect(messages(tree.root.findByType(Modal))).toHaveLength(1);
    expect(messages(tree.root)).toHaveLength(1);
    act(() => tree.unmount());
    jest.useRealTimers();
  });
});
