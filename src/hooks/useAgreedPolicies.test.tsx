import * as Effect from "effect/Effect";
import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { useAgreedPolicies } from "@/hooks/useAgreedPolicies";
import { onReconnect } from "@/lib/networkUtils";
import { agreedPoliciesRecorded } from "@/lib/policy-acceptance";
import { itemAt } from "@/test-support/checked-access";

const mockAuth = { isLoaded: true, isSignedIn: false, userId: null as string | null, getToken: jest.fn(async () => "clerk-token") };
jest.mock("@clerk/expo", () => ({ useAuth: () => mockAuth }));
jest.mock("@/lib/policy-acceptance", () => ({ agreedPoliciesRecorded: jest.fn() }));
jest.mock("@/lib/networkUtils", () => ({ onReconnect: jest.fn(() => () => {}) }));

function Harness() {
  useAgreedPolicies();
  return null;
}

let tree: ReactTestRenderer | null = null;
let listener: ((state: AppStateStatus) => void) | undefined;
const recorded: string[] = [];
const show = (userId: string | null) => {
  Object.assign(mockAuth, { isSignedIn: userId !== null, userId });
  act(() => {
    if (tree) tree.update(<Harness />);
    else tree = create(<Harness />);
  });
};

beforeEach(() => {
  recorded.length = 0;
  jest.mocked(agreedPoliciesRecorded).mockImplementation(({ userId }) => Effect.sync(() => void recorded.push(userId)));
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
    listener = handler as (state: AppStateStatus) => void;
    return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
});

it("sends a new account's agreement at sign-in, on return to the app and on reconnecting", () => {
  show(null);
  act(() => listener?.("active"));
  expect(recorded).toEqual([]);

  show("ana");
  expect(recorded).toEqual(["ana"]);
  act(() => listener?.("background"));
  act(() => listener?.("active"));
  expect(recorded).toEqual(["ana", "ana"]);
  act(() => itemAt(jest.mocked(onReconnect).mock.calls, -1)[0]());
  expect(recorded).toEqual(["ana", "ana", "ana"]);
});
