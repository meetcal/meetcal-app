import * as Effect from "effect/Effect";
import React from "react";
import { Switch } from "react-native";
import { act } from "react-test-renderer";

import { AnalyticsSetting } from "@/components/profile/AnalyticsSetting";
import { showToast } from "@/lib/toast";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

let mockShared = true;
const mockRead = Effect.sync(() => mockShared);
const mockChange = jest.fn((shared: boolean) =>
  Effect.sync(() => {
    mockShared = shared;
    return shared;
  }),
);
jest.mock("@/lib/posthog", () => ({
  get analyticsShared() {
    return mockRead;
  },
  analyticsSharingChanged: (shared: boolean) => mockChange(shared),
}));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));

async function shown() {
  const tree = renderTree(<AnalyticsSetting />);
  await flushEffects();
  const control = () => tree.root.findByType(Switch).props;
  const press = async () => {
    await act(async () => control().onValueChange());
    await flushEffects();
  };
  return { control, press };
}

beforeEach(() => {
  mockShared = true;
});

it("stops analytics and starts them again", async () => {
  const { control, press } = await shown();
  expect(control().value).toBe(true);
  await press();
  expect(control().value).toBe(false);
  await press();
  expect(control().value).toBe(true);
  expect(mockChange.mock.calls).toEqual([[false], [true]]);
});

it("shows a choice made earlier", async () => {
  mockShared = false;
  expect((await shown()).control().value).toBe(false);
});

it("keeps the old choice and says so when the new one cannot be saved", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockChange.mockReturnValueOnce(Effect.die(new Error("storage")));
  const { control, press } = await shown();
  await press();
  expect(control().value).toBe(true);
  expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Couldn't save your analytics choice. Please try again." });
});
