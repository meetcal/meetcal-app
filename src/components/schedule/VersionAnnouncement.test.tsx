import AsyncStorage from "@react-native-async-storage/async-storage";
import { Modal, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";

import { VersionAnnouncement, versionAnnouncementReset } from "@/components/schedule/VersionAnnouncement";
import { CURRENT_VERSION, VERSION_ANNOUNCEMENT_KEY } from "@/config/version-announcements";
import { promised } from "@/test-support/promising";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";
import { failNextWriteOf, holdNextRead } from "@/test-support/stored";

jest.mock("@/config/version-announcements", () => ({
  ...jest.requireActual<typeof import("@/config/version-announcements")>("@/config/version-announcements"),
  CURRENT_VERSION: "6.5.0",
}));

const isShown = (tree: ReactTestRenderer) => tree.root.findAllByType(Modal).some((modal) => modal.props.visible);

async function mount(): Promise<ReactTestRenderer> {
  const tree = renderTree(<VersionAnnouncement />);
  await flushEffects();
  return tree;
}

async function close(tree: ReactTestRenderer): Promise<void> {
  await act(async () => tree.root.findByProps({ accessibilityLabel: "Close", accessibilityRole: "button" }).props.onPress());
  await flushEffects();
}

describe("VersionAnnouncement", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await promised(versionAnnouncementReset);
  });

  it("renders the 6.5.0 features without an empty introduction", async () => {
    const tree = await mount();
    const labels = tree.root.findAllByType(Text).map((node) => node.props.children);
    expect(labels).toContain("Share your year in weightlifting with illustrated Wrapped stories.");
    expect(labels).not.toContain(undefined);
  });

  it("shows once, on one screen, and is remembered as seen when closed", async () => {
    const first = await mount();
    expect(isShown(first)).toBe(true);
    expect(isShown(await mount())).toBe(false);

    await close(first);

    expect(isShown(first)).toBe(false);
    expect(JSON.parse((await AsyncStorage.getItem(VERSION_ANNOUNCEMENT_KEY)) ?? "[]")).toEqual([CURRENT_VERSION]);
  });

  it("still shows on the next screen when the first one closes before the answer", async () => {
    const release = holdNextRead();
    const first = renderTree(<VersionAnnouncement />);
    await flushEffects();
    await act(async () => first.unmount());
    release();
    await flushEffects();

    expect(isShown(await mount())).toBe(true);
  });

  it("stays hidden for a version already seen", async () => {
    await AsyncStorage.setItem(VERSION_ANNOUNCEMENT_KEY, JSON.stringify([CURRENT_VERSION]));
    expect(isShown(await mount())).toBe(false);
  });

  it("closes even when it cannot be stored as seen", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const tree = await mount();
    failNextWriteOf(VERSION_ANNOUNCEMENT_KEY);

    await close(tree);

    expect(isShown(tree)).toBe(false);
    expect(error).toHaveBeenCalledWith("Error dismissing version announcement:", expect.any(Error));
    error.mockRestore();
  });
});
