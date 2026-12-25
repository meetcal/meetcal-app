import React from "react";
import { AccessibilityInfo, Modal, Platform, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { ToastHost, ToastProvider } from "@/components/ui/Toast";
import {
  DEFAULT_TOAST_DURATION_MS,
  SCREEN_READER_MIN_TOAST_DURATION_MS,
  showToast,
} from "@/lib/toast";
import { itemAt } from "@/test-support/checked-access";

jest.mock("@/components/ui/IconSymbol", () => ({ IconSymbol: () => null }));
jest.mock("@/lib/haptics", () => ({
  successNotification: jest.fn(),
  errorNotification: jest.fn(),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: jest.requireActual("react-native").View },
  Easing: { out: () => () => 0, cubic: () => 0 },
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  useSharedValue: (value: number) => jest.requireActual<typeof React>("react").useRef({ value }).current,
  useAnimatedStyle: () => ({}),
  withTiming: (value: number) => {
    if (value < 0) mockDismissals += 1;
    return value;
  },
}));

let mockDismissals = 0;

const { successNotification } = jest.requireMock("@/lib/haptics") as {
  successNotification: jest.Mock;
};

function texts(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAllByType(Text).map((node) => String(node.props.children));
}

describe("ToastHost", () => {
  let announce: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockDismissals = 0;
    announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    jest.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(false);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("announces each new toast to VoiceOver and marks it a live region for TalkBack", () => {
    const original = Platform.OS;
    Object.defineProperty(Platform, "OS", { get: () => "ios", configurable: true });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ToastHost />);
    });

    act(() => showToast({ type: "success", message: "Session 12 saved to your list" }));

    expect(announce).toHaveBeenCalledWith("Session 12 saved to your list");
    const banner = itemAt(renderer.root.findAll((node) => node.props.accessibilityRole === "alert"), 0);
    expect(banner.props.accessibilityLiveRegion).toBe("assertive");
    act(() => renderer.unmount());
    Object.defineProperty(Platform, "OS", { get: () => original, configurable: true });
  });

  it("shows a toast raised while a modal is open in the modal, then keeps it when the modal closes", () => {
    const Screen = ({ modalOpen }: { modalOpen: boolean }) => (
      <>
        <ToastHost />
        {modalOpen ? (
          <Modal visible transparent>
            <ToastHost />
          </Modal>
        ) : null}
      </>
    );
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<Screen modalOpen />);
    });

    act(() => {
      showToast({ type: "success", message: "Added 3 sessions" });
      renderer.update(<Screen modalOpen={false} />);
    });

    expect(texts(renderer)).toEqual(["Added 3 sessions"]);
    expect(successNotification).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("a toast while the modal stays open shows inside the modal only", () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <>
          <ToastHost />
          <Modal visible transparent>
            <ToastHost />
          </Modal>
        </>,
      );
    });

    act(() => showToast({ type: "error", message: "Couldn't add to calendar" }));

    const modal = renderer.root.findByType(Modal);
    expect(modal.findAllByType(Text).map((node) => node.props.children)).toEqual([
      "Couldn't add to calendar",
    ]);
    expect(texts(renderer)).toEqual(["Couldn't add to calendar"]);
    act(() => renderer.unmount());
  });

  it("does not announce twice when a modal closes after showing its toast", () => {
    const Screen = ({ modalOpen }: { modalOpen: boolean }) => (
      <>
        <ToastHost />
        {modalOpen ? (
          <Modal visible transparent>
            <ToastHost />
          </Modal>
        ) : null}
      </>
    );
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<Screen modalOpen />);
    });
    act(() => showToast({ type: "success", message: "Shared" }));
    expect(successNotification).toHaveBeenCalledTimes(1);

    act(() => renderer.update(<Screen modalOpen={false} />));

    expect(texts(renderer)).toEqual(["Shared"]);
    expect(successNotification).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  const ModalScreen = ({ modalOpen }: { modalOpen: boolean }) => (
    <>
      <ToastHost />
      {modalOpen ? (
        <Modal visible transparent>
          <ToastHost />
        </Modal>
      ) : null}
    </>
  );

  it("announces a toast once when a modal's host appears in the same update", () => {
    const App = ({ modalOpen }: { modalOpen: boolean }) => (
      <ToastProvider>
        <Modal visible transparent>
          {modalOpen ? <ToastHost /> : null}
        </Modal>
      </ToastProvider>
    );
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<App modalOpen={false} />);
    });
    act(() => {
      showToast({ type: "success", message: "Shared" });
      renderer.update(<App modalOpen />);
    });

    expect(renderer.root.findByType(Modal).findAllByType(Text)).toHaveLength(1);
    expect(texts(renderer)).toEqual(["Shared"]);
    expect(successNotification).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("keeps a toast up for a screen reader that answers after the toast appeared", async () => {
    let answer!: (enabled: boolean) => void;
    jest.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockReturnValue(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ToastHost />);
    });
    act(() => showToast({ type: "success", message: "Saved" }));

    act(() => jest.advanceTimersByTime(1000));
    await act(async () => {
      answer(true);
    });
    act(() => jest.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS));
    expect(texts(renderer)).toEqual(["Saved"]);
    expect(mockDismissals).toBe(0);

    act(() => jest.advanceTimersByTime(SCREEN_READER_MIN_TOAST_DURATION_MS));
    expect(mockDismissals).toBe(1);
    act(() => renderer.unmount());
  });

  it("does not make TalkBack read a toast again when a closing modal hands it down", () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ModalScreen modalOpen />);
    });
    act(() => showToast({ type: "success", message: "Shared" }));

    act(() => renderer.update(<ModalScreen modalOpen={false} />));

    const banner = itemAt(renderer.root.findAll((node) => node.props.accessibilityRole === "alert"), 0);
    expect(banner.props.accessibilityLabel).toBe("Shared");
    expect(banner.props.accessibilityLiveRegion).toBe("none");
    act(() => renderer.unmount());
  });

  it("does not bring back a dismissed toast when its modal closes during the exit animation", () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ModalScreen modalOpen />);
    });
    act(() => showToast({ type: "info", message: "Copied" }));
    const banner = itemAt(renderer.root.findAll((node) => node.props.accessibilityRole === "alert"), 0);

    act(() => {
      banner.props.onPress();
    });
    act(() => renderer.update(<ModalScreen modalOpen={false} />));

    expect(texts(renderer)).toEqual([]);
    act(() => renderer.unmount());
  });
});
