import React from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { act, create, type ReactTestInstance } from "react-test-renderer";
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

const alerts = (root: ReactTestInstance) =>
  root.findAll((node) => typeof node.type === "string" && node.props?.accessibilityRole === "alert");

const COULD_NOT_SAVE = { type: "error", message: "Couldn't save your starred clubs. Please try again." } as const;

describe.each([
  ["iOS", FilterSheet],
  ["Android", AndroidFilterSheet],
])("a message raised while the %s sheet is open", (_, Sheet) => {
  const app = (isOpen: boolean) => (
    <>
      <ToastHost />
      <Sheet visible={isOpen} onClose={jest.fn()}>
        <Text>Body</Text>
      </Sheet>
    </>
  );
  let tree!: ReturnType<typeof create>;

  beforeEach(() => {
    jest.useFakeTimers();
    act(() => {
      tree = create(app(true));
    });
  });

  afterEach(() => {
    act(() => tree.unmount());
    jest.useRealTimers();
  });

  it("shows on the sheet, and moves to the screen when the sheet closes", () => {
    act(() => {
      tree.root.findByType(Modal).props.onShow();
    });
    act(() => showToast(COULD_NOT_SAVE));
    expect(alerts(tree.root.findByType(Modal))).toHaveLength(1);
    expect(alerts(tree.root)).toHaveLength(1);

    act(() => tree.update(app(false)));
    expect(alerts(tree.root.findByType(Modal))).toHaveLength(0);
    expect(alerts(tree.root)).toHaveLength(1);
  });

  it("stays on the screen when the system never presents the sheet", () => {
    act(() => showToast(COULD_NOT_SAVE));
    expect(alerts(tree.root.findByType(Modal))).toHaveLength(0);
    expect(alerts(tree.root)).toHaveLength(1);
  });

  it("moves onto the sheet when it was raised while the sheet was still opening", () => {
    act(() => showToast(COULD_NOT_SAVE));
    act(() => {
      tree.root.findByType(Modal).props.onShow();
    });
    expect(alerts(tree.root.findByType(Modal))).toHaveLength(1);
    expect(alerts(tree.root)).toHaveLength(1);
  });
});
