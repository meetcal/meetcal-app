import React, { useState } from "react";
import { act, create } from "react-test-renderer";
import {
  SavedSessionsProvider,
  useSavedSessions,
} from "@/contexts/SavedSessionsContext";

const mockHookValue = {
  savedSessions: [],
  isLoading: false,
  authExpired: false,
  loadSavedSessions: jest.fn(async () => {}),
  saveSessionsFromAthletes: jest.fn(async () => true),
  saveSession: jest.fn(async () => true),
  removeSession: jest.fn(async () => true),
  isSessionSaved: jest.fn(() => false),
  resetAllSessions: jest.fn(async () => true),
};

jest.mock("@/hooks/useSavedSessions", () => ({
  useSavedSessions: () => mockHookValue,
}));

type ContextValue = ReturnType<typeof useSavedSessions>;

describe("SavedSessionsProvider", () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("passes the hook's memoised object through unchanged across provider re-renders", async () => {
    const seen: ContextValue[] = [];
    let bump: () => void = () => {};

    function Consumer() {
      seen.push(useSavedSessions());
      return null;
    }
    function Shell() {
      const [, setTick] = useState(0);
      bump = () => setTick((t) => t + 1);
      return (
        <SavedSessionsProvider>
          <Consumer />
        </SavedSessionsProvider>
      );
    }

    await act(async () => {
      create(<Shell />);
    });
    await act(async () => {
      bump();
    });

    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[0]).toBe(mockHookValue);
    expect(new Set(seen).size).toBe(1);
  });

  it("throws outside the provider", () => {
    function Orphan() {
      useSavedSessions();
      return null;
    }

    expect(() =>
      act(() => {
        create(<Orphan />);
      }),
    ).toThrow("useSavedSessions must be used within a SavedSessionsProvider");
  });
});
