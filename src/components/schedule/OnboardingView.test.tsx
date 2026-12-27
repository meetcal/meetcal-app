import React from "react";
import { Modal, Text } from "react-native";
import { act, type ReactTestRenderer } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Calendar from "expo-calendar/legacy";
import * as Notifications from "expo-notifications";
import { OnboardingView } from "@/components/schedule/OnboardingView";
import { CURRENT_VERSION, VERSION_ANNOUNCEMENT_KEY } from "@/config/version-announcements";
import { onboardingComplete } from "@/lib/onboarding";
import { flushEffects } from "@/test-support/async";
import { promising } from "@/test-support/promising";
import { renderTree } from "@/test-support/render";
import { failNextWriteOf } from "@/test-support/stored";

jest.mock("expo-calendar/legacy", () => ({
  getCalendarPermissionsAsync: jest.fn(async () => ({ status: "undetermined" })),
  requestCalendarPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
}));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5 },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ status: "undetermined" })),
  requestPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
}));

const checkOnboardingComplete = promising(() => onboardingComplete);

async function mount(onComplete: () => void): Promise<ReactTestRenderer> {
  const renderer = renderTree(<OnboardingView visible onComplete={onComplete} />);
  await flushEffects();
  return renderer;
}

function texts(renderer: ReactTestRenderer): string[] {
  return renderer.root.findAllByType(Text).map((node) => [].concat(node.props.children).join(""));
}

function pressable(renderer: ReactTestRenderer, label: string) {
  return renderer.root
    .findAll(
      (node) =>
        typeof node.props.onPress === "function" &&
        node.findAllByType(Text).some((text) => text.props.children === label),
    )
    .at(-1);
}

describe("OnboardingView", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(console, "log").mockImplementation(() => {});
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("never counts the features wrong or points at a tab position", async () => {
    const renderer = await mount(() => {});
    const seen: string[] = [];
    for (let page = 1; page < 9; page += 1) {
      seen.push(...texts(renderer));
      await act(async () => {
        pressable(renderer, "Next")!.props.onPress();
      });
    }
    const copy = seen.join(" ");
    expect(copy).not.toMatch(/\d main features/);
    expect(copy).not.toMatch(/bottom right/);
    expect(copy).toMatch(/Start List tab/);
  });

  it("Skip jumps to the permissions page, which still asks before finishing", async () => {
    const onComplete = jest.fn();
    const renderer = await mount(onComplete);

    await act(async () => {
      pressable(renderer, "Skip")!.props.onPress();
    });

    expect(texts(renderer)).toContain("Calendar & Notification Access");
    expect(pressable(renderer, "Skip")).toBeUndefined();
    expect(onComplete).not.toHaveBeenCalled();

    await act(async () => {
      pressable(renderer, "Done")!.props.onPress();
    });
    await flushEffects();

    expect(Calendar.requestCalendarPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(await checkOnboardingComplete()).toBe(true);
    expect(JSON.parse((await AsyncStorage.getItem(VERSION_ANNOUNCEMENT_KEY)) ?? "[]")).toContain(
      CURRENT_VERSION,
    );
  });

  it("Android back skips to the last page, then leaves without prompting", async () => {
    const onComplete = jest.fn();
    const renderer = await mount(onComplete);
    const back = () => renderer.root.findByType(Modal).props.onRequestClose();

    await act(async () => {
      back();
    });
    expect(texts(renderer)).toContain("Calendar & Notification Access");

    await act(async () => {
      back();
    });
    await flushEffects();

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(Calendar.requestCalendarPermissionsAsync).not.toHaveBeenCalled();
    expect(await checkOnboardingComplete()).toBe(true);
  });

  it("finishes when both permission requests and the save fail", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(Calendar.requestCalendarPermissionsAsync).mockRejectedValueOnce(new Error("calendar"));
    jest.mocked(Notifications.getPermissionsAsync).mockRejectedValueOnce(new Error("notifications"));
    const onComplete = jest.fn();
    const renderer = await mount(onComplete);
    await act(async () => pressable(renderer, "Skip")!.props.onPress());
    failNextWriteOf("@onboarding_completed");

    await act(async () => pressable(renderer, "Done")!.props.onPress());
    await flushEffects();

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(jest.mocked(console.error).mock.calls.map(([message]) => message).sort()).toEqual([
      "Calendar permission error:",
      "Error saving onboarding status:",
      "Notification permission error:",
    ]);
  });

  it("asks for the calendar and notifications together, not one after the other", async () => {
    jest.mocked(Calendar.requestCalendarPermissionsAsync).mockReturnValueOnce(new Promise(() => {}));
    const renderer = await mount(() => {});
    await act(async () => pressable(renderer, "Skip")!.props.onPress());

    await act(async () => pressable(renderer, "Done")!.props.onPress());
    await flushEffects();

    expect(Calendar.requestCalendarPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it("logs a bug in the screen it hands over to", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const bug = new Error("bug");
    const renderer = await mount(() => {
      throw bug;
    });
    const back = () => renderer.root.findByType(Modal).props.onRequestClose();
    await act(async () => back());
    await act(async () => back());
    await flushEffects();

    expect(error).toHaveBeenCalledWith("Error finishing onboarding:", bug);
  });
});
