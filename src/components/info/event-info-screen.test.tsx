import { openBrowserAsync } from "expo-web-browser";
import React from "react";
import { Linking } from "react-native";
import { act, create } from "react-test-renderer";

import EventInfoScreen from "@/components/info/EventInfoScreen";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

let mockMeet: unknown = null;
jest.mock("@/contexts/SelectedMeetContext", () => ({
  useSelectedMeet: () => ({ meetDetails: mockMeet, isLoading: false }),
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const chevrons = (tree: ReturnType<typeof create>) =>
  tree.root.findAll((node) => node.props.name === "chevron.right" && typeof node.type !== "string");

const meet = (venue: unknown) => ({
  name: "Spring Open",
  venue,
  dates: { start: "2099-06-20", end: "2099-06-21" },
  time: { timeZone: "America/New_York", timeZoneIdentifier: "America/New_York", abbreviation: "EDT" },
});

function render() {
  return renderTree(<EventInfoScreen />);
}

describe("EventInfoScreen venue", () => {
  it("links a real address to Maps", () => {
    mockMeet = meet({
      name: "Convention Center",
      address: { street: "1 Main St", city: "Columbus", state: "OH", zip: "43215" },
    });
    const tree = render();
    expect(tree.root.findAllByProps({ testID: "info-venue-address" }).length).toBeGreaterThan(0);
    expect(chevrons(tree).length).toBeGreaterThan(0);
  });

  it("shows no tappable row for the backend's stand-in venue", () => {
    mockMeet = meet({
      name: "Spring Open",
      address: { street: "", city: "Unknown", state: "Unknown", zip: "Unknown" },
    });
    const tree = render();
    expect(tree.root.findAllByProps({ testID: "info-venue-address" })).toHaveLength(0);
    expect(chevrons(tree)).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "info-venue-name" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "info-venue-divider" })).toHaveLength(0);
  });
});

describe("EventInfoScreen links", () => {
  const withMaps = (maps: { venueMapPdfUrl?: string; venueMapAppleUrl?: string }) => ({
    ...meet({ name: "Convention Center", address: { street: "1 Main St", city: "Columbus", state: "OH", zip: "43215" } }),
    ...maps,
  });
  const press = async (testID: string) => {
    const tree = render();
    act(() => {
      tree.root.findAllByProps({ testID }).find((node) => node.props.onPress)!.props.onPress();
    });
    await flushEffects();
    act(() => tree.unmount());
  };

  let openURL: jest.SpyInstance;
  let canOpenURL: jest.SpyInstance;
  beforeEach(() => {
    openURL = jest.spyOn(Linking, "openURL").mockResolvedValue();
    canOpenURL = jest.spyOn(Linking, "canOpenURL").mockResolvedValue(true);
  });
  afterEach(() => jest.restoreAllMocks());

  it("opens the address in the device's maps app, or in Google Maps when it cannot", async () => {
    mockMeet = withMaps({});
    await press("info-venue-address");
    expect(openURL).toHaveBeenLastCalledWith(expect.stringMatching(/^http:\/\/maps\.apple\.com/));

    canOpenURL.mockResolvedValueOnce(false);
    await press("info-venue-address");
    expect(openURL).toHaveBeenLastCalledWith(expect.stringMatching(/^https:\/\/www\.google\.com\/maps/));

    openURL.mockClear();
    canOpenURL.mockRejectedValueOnce(new Error("no answer"));
    await press("info-venue-address");
    expect(openURL).toHaveBeenLastCalledWith(expect.stringMatching(/^https:\/\/www\.google\.com\/maps/));
  });

  it("opens the only venue map there is, and logs a PDF that would not open", async () => {
    mockMeet = withMaps({ venueMapAppleUrl: "https://maps.apple.com/venue" });
    await press("info-venue-map");
    expect(openURL).toHaveBeenLastCalledWith("https://maps.apple.com/venue");

    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const refusal = new Error("no browser");
    jest.mocked(openBrowserAsync).mockRejectedValueOnce(refusal);
    mockMeet = withMaps({ venueMapPdfUrl: "https://meetcal.app/venue.pdf" });
    await press("info-venue-map");
    expect(openBrowserAsync).toHaveBeenCalledWith("https://meetcal.app/venue.pdf");
    expect(error).toHaveBeenCalledWith("Failed to open venue map PDF:", refusal);
  });
});
