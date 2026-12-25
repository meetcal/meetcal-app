import React from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";

import { UpdateNotification } from "@/components/schedule/UpdateNotification";
import { renderTree } from "@/test-support/render";

const mockShowOverlay = jest.fn();
jest.mock("@/lib/startup-splash", () => ({
  splashGate: { showOverlay: () => mockShowOverlay() },
}));

let mockOta = {
  isUpdateAvailable: false,
  isDownloading: false,
  error: null as string | null,
  downloadAndRestart: jest.fn(),
  dismissUpdate: jest.fn(),
};
jest.mock("@/hooks/useOTAUpdates", () => ({
  useOTAUpdates: () => mockOta,
}));

function render(): ReactTestRenderer {
  return renderTree(<UpdateNotification />);
}

describe("UpdateNotification and the launch splash", () => {
  beforeEach(() => {
    mockShowOverlay.mockClear();
    mockOta = { ...mockOta, isUpdateAvailable: false, error: null };
  });

  it("leaves the splash alone while there is nothing to show", () => {
    const tree = render();
    expect(mockShowOverlay).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("takes the splash down when the update prompt appears", () => {
    const tree = render();
    mockOta = { ...mockOta, isUpdateAvailable: true };
    act(() => {
      tree.update(<UpdateNotification />);
    });
    expect(mockShowOverlay).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it("does the same for the update error dialog", () => {
    mockOta = { ...mockOta, error: "Download failed" };
    const tree = render();
    expect(mockShowOverlay).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });
});
