import * as Effect from "effect/Effect";
import React from "react";
import { ScrollView, StyleSheet } from "react-native";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { CalendarDestinationPickerModal } from "@/components/calendar/CalendarDestinationPickerModal";
import EventInfoScreen from "@/components/info/EventInfoScreen";
import { MeetSelectionModal } from "@/components/schedule/MeetSelectionModal";
import type { MeetsListState } from "@/lib/meets-list-state";
import { OnboardingView } from "@/components/schedule/OnboardingView";
import { UpdateNotification } from "@/components/schedule/UpdateNotification";
import ActionModal from "@/components/start-list/ActionModal";
import { itemAt } from "@/test-support/checked-access";
import { renderTree } from "@/test-support/render";

let mockError: string | null = null;
jest.mock("@/hooks/useOTAUpdates", () => ({
  useOTAUpdates: () => ({
    isUpdateAvailable: true,
    isDownloading: false,
    error: mockError,
    downloadAndRestart: jest.fn(),
    dismissUpdate: jest.fn(),
  }),
}));
jest.mock("@/utils/notifications", () => jest.requireActual<typeof import("@/test-support/mocked-notifications")>("@/test-support/mocked-notifications").mockedNotifications);
jest.mock("expo-calendar/legacy", () => ({ requestCalendarPermissionsAsync: jest.fn() }));
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({
    isLoading: false,
    meetDetails: {
      name: "Test Meet",
      venueMapPdfUrl: "https://example.com/map.pdf",
      venueMapAppleUrl: "https://maps.apple.com/",
    },
  }),
}));

const noop = () => {};

const onboarding = <OnboardingView visible onComplete={noop} />;

const saveAthletes = (
  <ActionModal
    visible
    onClose={noop}
    athleteCount={3}
    isSubscribed
    onSaveAll={noop}
    onSaveToCalendar={noop}
    onCreateShareableSchedule={noop}
    onDownloadShareableSchedule={noop}
  />
);

const meetSelector = (meetsState: MeetsListState) => (
  <MeetSelectionModal
    visible
    onClose={noop}
    meets={[]}
    selectedMeet={null}
    onSelectMeet={() => Effect.void}
    onRefresh={() => {}}
    isRefreshing={false}
    meetsState={meetsState}
  />
);

const calendarPicker = (
  <CalendarDestinationPickerModal
    visible
    title="Choose Calendar"
    destinations={[]}
    onClose={noop}
    onSelect={noop}
    onClear={noop}
  />
);

const isHost = (node: ReactTestInstance) => typeof node.type === "string";

const textIn = (node: ReactTestInstance): string =>
  node
    .findAll((child) => isHost(child) && child.children.some((text) => typeof text === "string"))
    .flatMap((child) => child.children.filter((text) => typeof text === "string"))
    .join(" ");

const labelsIn = (node: ReactTestInstance): string[] =>
  node
    .findAll((child) => isHost(child) && typeof child.props.accessibilityLabel === "string")
    .map((child) => child.props.accessibilityLabel);

function dialogIn(tree: ReactTestRenderer, testID: string) {
  const card = tree.root.find((node) => isHost(node) && node.props.testID === testID);
  const scrolls = card.findAllByType(ScrollView);
  return { card, scrolls, body: itemAt(scrolls, 0) };
}

function openVenueMap(): ReactTestRenderer {
  const tree = renderTree(<EventInfoScreen />);
  act(() => {
    itemAt(
      tree.root.findAll(
        (node) => node.props.testID === "info-venue-map" && typeof node.props.onPress === "function",
      ),
      0,
    ).props.onPress();
  });
  return tree;
}

beforeEach(() => {
  mockError = null;
});

it.each([
  ["onboarding", () => renderTree(onboarding), "Welcome to MeetCal", ["Next", "Skip"]],
  ["update-notification", () => renderTree(<UpdateNotification />), "A new version", ["Later", "Update Now"]],
  ["venue-map-chooser", openVenueMap, "PDF Apple Maps", ["Cancel"]],
  ["save-athletes-modal", () => renderTree(saveAthletes), "Download Shareable Schedule", ["Close"]],
  ["meet-selection-modal", () => renderTree(meetSelector("ready")), "No meets within", ["Close meet selector"]],
  ["meet-selection-modal", () => renderTree(meetSelector("failed")), "Couldn't load meets.", ["Close meet selector"]],
  ["meet-selection-modal", () => renderTree(meetSelector("loading")), "Loading meets...", ["Close meet selector"]],
  ["calendar-picker", () => renderTree(calendarPicker), "No writable calendars", ["Close", "Clear Selection"]],
])("%s scrolls its text and keeps the way out in view", (testID, open, text, waysOut) => {
  const { card, scrolls, body } = dialogIn(open(), testID);

  expect(scrolls).toHaveLength(1);
  expect(StyleSheet.flatten(body.props.style)).toMatchObject({ flexGrow: 0, flexShrink: 1 });
  expect(textIn(body)).toContain(text);

  const wordsIn = (node: ReactTestInstance) => [textIn(node), ...labelsIn(node)].join(" ");
  for (const wayOut of waysOut) {
    expect(wordsIn(card)).toContain(wayOut);
    expect(wordsIn(body)).not.toContain(wayOut);
  }
});

it("keeps Dismiss in view under a long update error", () => {
  mockError = "Download failed";
  const { card, body } = dialogIn(renderTree(<UpdateNotification />), "update-notification");
  expect(textIn(body)).toContain("Download failed");
  expect(textIn(body)).not.toContain("Dismiss");
  expect(textIn(card)).toContain("Dismiss");
});

it("starts each onboarding page at its top", () => {
  const tree = renderTree(onboarding);
  const first = dialogIn(tree, "onboarding").body.instance;
  act(() => {
    itemAt(
      tree.root.findAll((node) => typeof node.props.onPress === "function" && textIn(node) === "Next"),
      0,
    ).props.onPress();
  });
  const { body } = dialogIn(tree, "onboarding");
  expect(textIn(body)).toContain("Schedule View");
  expect(body.instance).not.toBe(first);
});
