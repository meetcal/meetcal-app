import React from "react";
import { type ModalProps, Platform, View } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { WindowInsetsProvider } from "@/contexts/WindowInsetsContext";
import { AppModal } from "@/components/ui/AppModal";
import { renderTree } from "@/test-support/render";

jest.mock("react-native-safe-area-context", () => jest.requireActual("react-native-safe-area-context"));

const WINDOW_INSETS = { top: 0, bottom: 21, left: 0, right: 84 };
const realPlatform = Platform.OS;

afterEach(() => {
  Platform.OS = realPlatform;
});

function open(presentationStyle?: ModalProps["presentationStyle"]) {
  return renderTree(
    <SafeAreaInsetsContext.Provider value={WINDOW_INSETS}>
      <AppModal visible presentationStyle={presentationStyle}>
        {(screenInsets) => <View testID="content" style={screenInsets} />}
      </AppModal>
    </SafeAreaInsetsContext.Provider>,
  );
}

const contentInsets = (tree: ReactTestRenderer) =>
  tree.root.findByType(View).props.style;

const measuredAreas = (tree: ReactTestRenderer) =>
  tree.root.findAll(
    (node) => typeof node.type === "string" && node.props.onInsetsChange !== undefined,
  );

function reportSheetInsets(tree: ReactTestRenderer, right: number) {
  act(() => {
    measuredAreas(tree)[0]?.props.onInsetsChange({
      nativeEvent: {
        insets: { top: 0, bottom: 0, left: 0, right },
        frame: { x: 0, y: 0, width: 458, height: 463 },
      },
    });
  });
}

describe("AppModal", () => {
  it("lets a page sheet that stops short of the iPhone Duo side band fill its width", () => {
    const tree = open("pageSheet");
    reportSheetInsets(tree, 0);
    expect(contentInsets(tree)).toEqual({ paddingLeft: 0, paddingRight: 0 });
  });

  it("keeps a page sheet that reaches the side band clear of it", () => {
    const tree = open("pageSheet");
    reportSheetInsets(tree, 84);
    expect(contentInsets(tree)).toEqual({ paddingLeft: 0, paddingRight: 84 });
  });

  it("gives a modal that covers the window the window's insets", () => {
    const tree = open();
    expect(measuredAreas(tree)).toHaveLength(0);
    expect(contentInsets(tree)).toEqual({ paddingLeft: 0, paddingRight: 84 });
  });

  it("clears the status bar in a modal opened while the offline banner covers its screen's top", () => {
    const seenTops: number[] = [];
    function Content() {
      seenTops.push(useSafeAreaInsets().top);
      return null;
    }
    renderTree(
      <WindowInsetsProvider value={{ ...WINDOW_INSETS, top: 62 }}>
        <SafeAreaInsetsContext.Provider value={WINDOW_INSETS}>
          <AppModal visible>{() => <Content />}</AppModal>
        </SafeAreaInsetsContext.Provider>
      </WindowInsetsProvider>,
    );
    expect(seenTops).toEqual([62]);
  });

  it("keeps the window's insets on Android, where a page sheet covers the window", () => {
    Platform.OS = "android";
    const tree = open("pageSheet");
    expect(measuredAreas(tree)).toHaveLength(0);
    expect(contentInsets(tree)).toEqual({ paddingLeft: 0, paddingRight: 84 });
  });
});
