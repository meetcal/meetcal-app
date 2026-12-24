import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { ACCESS_PASS_READY_TIMEOUT_MS, accessPassFor, awaitsAccessPassSource, resetAccessPassSourceForTests } from "@/lib/api/premium-queries";
import { loadAccessPass } from "@/lib/access-pass";
import { useServerDataAccess } from "./useServerDataAccess";

const mockAuth = { isLoaded: true as boolean, isSignedIn: true as boolean, userId: "user_a" as string | null, getToken: jest.fn(async () => "clerk-token") };
const mockHint: { state: { isSignedIn: boolean; timestamp: number; userId?: string } | null } = { state: null };
const mockSubscription: { isSubscribed: boolean | null; isLoading: boolean } = { isSubscribed: true, isLoading: false };

jest.mock("@clerk/expo", () => ({ useAuth: () => mockAuth }));
jest.mock("@/contexts/SubscriptionContext", () => ({ useSubscription: () => mockSubscription }));
jest.mock("@/lib/authCache", () => ({ getCachedAuthState: jest.fn(async () => mockHint.state) }));
const mockStored: { value: { owner: string; pass: string; rotatesAt: number } | null } = { value: null };
jest.mock("@/lib/access-pass", () => ({
  loadAccessPass: jest.fn(async () => ({ pass: "p1", rotatesAt: Date.now() + 60_000 })),
  storedAccessPassFor: (owner: string) => ({
    read: async () =>
      mockStored.value?.owner === owner ? { pass: mockStored.value.pass, rotatesAt: mockStored.value.rotatesAt } : null,
    write: async (pass: { pass: string; rotatesAt: number }) => {
      mockStored.value = { owner, ...pass };
    },
    forget: async () => {
      mockStored.value = null;
    },
  }),
  forgetStoredAccessPass: jest.fn(async () => {
    mockStored.value = null;
  }),
}));

function Harness() {
  useServerDataAccess();
  return null;
}

let tree: ReactTestRenderer | null = null;
const render = () =>
  act(() => {
    if (tree) tree.update(<Harness />);
    else tree = create(<Harness />);
  });

beforeEach(() => {
  mockAuth.isLoaded = true;
  mockHint.state = null;
  mockAuth.isSignedIn = true;
  mockAuth.userId = "user_a";
  mockSubscription.isSubscribed = true;
  mockSubscription.isLoading = false;
  mockStored.value = null;
  jest.mocked(loadAccessPass).mockClear();
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  resetAccessPassSourceForTests();
});

describe("useServerDataAccess", () => {
  it("fetches a subscriber's pass at once, so the first premium read does not wait", async () => {
    render();
    await act(async () => {});
    expect(loadAccessPass).toHaveBeenCalledTimes(1);
    await expect(accessPassFor("results:byNames")).resolves.toBe("p1");
    expect(loadAccessPass).toHaveBeenCalledTimes(1);
  });

  it("gives free and signed-out users no pass", async () => {
    mockSubscription.isSubscribed = false;
    render();
    await expect(accessPassFor("results:byNames")).resolves.toBeUndefined();
    mockSubscription.isSubscribed = true;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    render();
    await expect(accessPassFor("results:byNames")).resolves.toBeUndefined();
    expect(loadAccessPass).not.toHaveBeenCalled();
  });

  it("on a cold start, waits for Clerk while the auth hint says someone is signed in, then fetches once", async () => {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    mockHint.state = { isSignedIn: true, timestamp: Date.now(), userId: "user_a" };
    render();
    await act(async () => {});
    const pending = accessPassFor("results:byNames");
    expect(loadAccessPass).not.toHaveBeenCalled();
    mockAuth.isLoaded = true;
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_a";
    render();
    await expect(pending).resolves.toBe("p1");
    expect(loadAccessPass).toHaveBeenCalledTimes(1);
  });

  it("does not wait for Clerk when the hint says nobody is signed in", async () => {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    mockHint.state = { isSignedIn: false, timestamp: Date.now() };
    render();
    await act(async () => {});
    expect(awaitsAccessPassSource()).toBe(false);
    await expect(accessPassFor("results:byNames")).resolves.toBeUndefined();
  });

  it("holds a cold start's reads until Clerk loads when the hint has expired", async () => {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    render();
    await act(async () => {});
    const read = accessPassFor("results:bests");
    mockAuth.isLoaded = true;
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_a";
    render();
    await expect(read).resolves.toBe("p1");
  });

  it("holds a cold start's reads while the subscription is still loading", async () => {
    mockSubscription.isSubscribed = null;
    mockSubscription.isLoading = true;
    render();
    const read = accessPassFor("results:bests");
    mockSubscription.isSubscribed = true;
    mockSubscription.isLoading = false;
    render();
    await expect(read).resolves.toBe("p1");
  });

  it.each([
    ["free", { isSubscribed: false, isLoading: false }, true],
    ["signed out while the subscription loads", { isSubscribed: null, isLoading: true }, false],
    ["unable to confirm the subscription", { isSubscribed: null, isLoading: false }, true],
  ])("decides at once that a reader who is %s gets no pass", (_who, subscription, isSignedIn) => {
    Object.assign(mockSubscription, subscription);
    mockAuth.isSignedIn = isSignedIn;
    mockAuth.userId = isSignedIn ? "user_a" : null;
    render();
    expect(awaitsAccessPassSource()).toBe(false);
  });

  function coldStart(hintUserId: string) {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    mockHint.state = { isSignedIn: true, timestamp: Date.now(), userId: hintUserId };
  }

  it("goes without a pass, fetching nothing, when Clerk never loads (an offline cold start)", async () => {
    jest.useFakeTimers();
    try {
      coldStart("user_a");
      render();
      await act(async () => {});
      const read = accessPassFor("results:byNames");
      await act(async () => {
        jest.advanceTimersByTime(ACCESS_PASS_READY_TIMEOUT_MS);
      });
      await expect(read).resolves.toBeUndefined();
      expect(loadAccessPass).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("drops a read waiting on the hint when Clerk loads signed out", async () => {
    coldStart("user_a");
    render();
    await act(async () => {});
    const read = accessPassFor("results:byNames");
    mockAuth.isLoaded = true;
    render();
    await expect(read).resolves.toBeUndefined();
    expect(loadAccessPass).not.toHaveBeenCalled();
  });

  it("fetches for the user Clerk loads, not the one the hint named", async () => {
    coldStart("user_a");
    render();
    await act(async () => {});
    const stale = accessPassFor("results:byNames");
    mockAuth.isLoaded = true;
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_b";
    render();
    await expect(stale).resolves.toBeUndefined();
    await expect(accessPassFor("results:byNames")).resolves.toBe("p1");
    expect(loadAccessPass).toHaveBeenCalledTimes(1);
  });

  it("forgets the pass when the user changes", async () => {
    render();
    await accessPassFor("results:byNames");
    mockAuth.userId = "user_b";
    render();
    await act(async () => {});
    expect(loadAccessPass).toHaveBeenCalledTimes(2);
  });
});

describe("the pass kept across restarts", () => {
  it("uses the stored pass until it rotates, without fetching or waiting for Clerk", async () => {
    mockAuth.isLoaded = false;
    mockHint.state = { isSignedIn: true, timestamp: Date.now(), userId: "user_a" };
    mockStored.value = { owner: "user_a", pass: "kept", rotatesAt: Date.now() + 60 * 60_000 };
    render();
    await act(async () => {});
    await expect(accessPassFor("reference:records")).resolves.toBe("kept");
    expect(loadAccessPass).not.toHaveBeenCalled();
  });

  it("does not use another user's stored pass, and stores the one it fetches", async () => {
    mockStored.value = { owner: "user_b", pass: "theirs", rotatesAt: Date.now() + 60 * 60_000 };
    render();
    await act(async () => {});
    await expect(accessPassFor("reference:records")).resolves.toBe("p1");
    expect(mockStored.value).toMatchObject({ owner: "user_a", pass: "p1" });
  });

  it("fetches a new pass once the stored one has rotated", async () => {
    mockStored.value = { owner: "user_a", pass: "old", rotatesAt: Date.now() - 1 };
    render();
    await act(async () => {});
    await expect(accessPassFor("reference:records")).resolves.toBe("p1");
  });

  it("forgets the stored pass on sign-out and when the user does not subscribe", async () => {
    mockStored.value = { owner: "user_a", pass: "kept", rotatesAt: Date.now() + 60_000 };
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    render();
    await act(async () => {});
    expect(mockStored.value).toBeNull();

    mockStored.value = { owner: "user_a", pass: "kept", rotatesAt: Date.now() + 60_000 };
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_a";
    mockSubscription.isSubscribed = false;
    render();
    await act(async () => {});
    expect(mockStored.value).toBeNull();
  });
});
