import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { AtlasHook } from "@/components/atlas/AtlasHook";
import { posthog } from "@/lib/posthog";
import { openWebLink } from "@/utils/openWebLink";

jest.mock("@/lib/posthog", () => ({ posthog: { capture: jest.fn() } }));
jest.mock("@/utils/openWebLink", () => ({ openWebLink: jest.fn(async () => undefined) }));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));

const START_FREE_URL =
  "https://atlas.meetcal.app/start?plan=free&utm_source=meetcal&utm_medium=app_coach_view&utm_campaign=atlas_coach_free&utm_content=meet-alpha";

function render(element: React.ReactElement): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(element);
  });
  return tree;
}

function hook(tree: ReactTestRenderer, testID: string) {
  return tree.root.find((node) => typeof node.type !== "string" && node.props.testID === testID);
}

describe("AtlasHook", () => {
  beforeEach(() => jest.clearAllMocks());

  it("renders nothing until a meet is selected", () => {
    for (const meetName of [null, undefined, ""]) {
      const tree = render(<AtlasHook surface="app_coach_view" meetName={meetName} />);
      expect(tree.toJSON()).toBeNull();
      act(() => tree.unmount());
    }
  });

  it("records the click with its tags, then opens the tagged Atlas link", () => {
    const tree = render(<AtlasHook surface="app_coach_view" meetName="Meet Alpha" />);
    const link = hook(tree, "atlas-hook-app_coach_view");

    expect(link.props.accessibilityLabel).toBe(
      "Coaching athletes at this meet? Program their peak in Atlas. Start Free",
    );
    act(() => {
      link.props.onPress();
    });

    expect(posthog.capture).toHaveBeenCalledWith("atlas_link_clicked", {
      url: START_FREE_URL,
      utm_medium: "app_coach_view",
      utm_campaign: "atlas_coach_free",
      utm_content: "meet-alpha",
    });
    expect(openWebLink).toHaveBeenCalledWith(START_FREE_URL);
    act(() => tree.unmount());
  });
});
