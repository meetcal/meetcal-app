import React from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { ClerkAccountModal } from "@/components/profile/ClerkAccountModal";
import { UserProfileView } from "@clerk/expo/native-components";
import { SHARED_SIGN_IN_WARNING } from "@/lib/account-deletion";
import { renderTree } from "@/test-support/render";

let mockIsSignedIn: boolean | undefined = true;
jest.mock("@clerk/expo", () => ({
  useAuth: () => ({ isSignedIn: mockIsSignedIn }),
}));

jest.mock("@clerk/expo/native-components", () => ({
  UserProfileView: jest.fn(() => null),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 84, right: 0 }),
}));

const mockUserProfileView = UserProfileView as unknown as jest.Mock;

function render(props: { visible: boolean; onClose: () => void; onSignedOut: () => void }) {
  return renderTree(<ClerkAccountModal {...props} />);
}

function rerender(
  tree: ReactTestRenderer,
  props: { visible: boolean; onClose: () => void; onSignedOut: () => void },
) {
  act(() => {
    tree.update(<ClerkAccountModal {...props} />);
  });
}

describe("ClerkAccountModal", () => {
  beforeEach(() => {
    mockIsSignedIn = true;
    mockUserProfileView.mockClear();
  });

  it("shows Clerk's account screen and closes when it is dismissed", () => {
    const props = { visible: true, onClose: jest.fn(), onSignedOut: jest.fn() };
    const tree = render(props);

    expect(mockUserProfileView).toHaveBeenCalled();
    const viewProps = mockUserProfileView.mock.calls.at(-1)?.[0];
    expect(viewProps.isDismissible).toBe(true);

    act(() => {
      viewProps.onDismiss();
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onSignedOut).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("warns that Atlas shares the sign-in above Clerk's own delete button", () => {
    const tree = render({ visible: true, onClose: jest.fn(), onSignedOut: jest.fn() });
    expect(tree.root.findAllByType(Text).map(({ props }) => props.children)).toContain(SHARED_SIGN_IN_WARNING);
    act(() => tree.unmount());
  });

  it("closes and hands off once when the user signs out inside Clerk's screen", () => {
    const props = { visible: true, onClose: jest.fn(), onSignedOut: jest.fn() };
    const tree = render(props);

    mockIsSignedIn = false;
    rerender(tree, props);
    rerender(tree, props);

    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onSignedOut).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("does nothing on a sign-out while the sheet is closed", () => {
    const props = { visible: false, onClose: jest.fn(), onSignedOut: jest.fn() };
    const tree = render(props);

    mockIsSignedIn = false;
    rerender(tree, props);

    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onSignedOut).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("does not treat a user who was never signed in as a sign-out", () => {
    mockIsSignedIn = false;
    const props = { visible: true, onClose: jest.fn(), onSignedOut: jest.fn() };
    const tree = render(props);
    rerender(tree, props);

    expect(props.onSignedOut).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("keeps the account screen clear of the iPhone Duo side band", () => {
    const tree = render({ visible: true, onClose: jest.fn(), onSignedOut: jest.fn() });
    const container = tree.root.findByType(Modal).findAllByType(View)[0];
    const style = StyleSheet.flatten(container?.props.style);
    expect({ left: style.paddingLeft, right: style.paddingRight }).toEqual({ left: 84, right: 0 });
  });
});
