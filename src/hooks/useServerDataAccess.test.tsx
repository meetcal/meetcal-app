import * as Effect from "effect/Effect";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { accessPass, ACCESS_PASS_READY_TIMEOUT_MS, awaitsAccessPassSource, resetAccessPassSourceForTests } from "@/lib/api/premium-queries";
import { passForRead } from "@/test-support/subscriber";
import { useServerDataAccess } from "./useServerDataAccess";

const mockAuth = { isLoaded: true as boolean, isSignedIn: true as boolean, userId: "user_a" as string | null, getToken: jest.fn(async () => "clerk-token") };
const mockHint: { state: { isSignedIn: boolean; timestamp: number; userId?: string } | null } = { state: null };
const mockSubscription: { isSubscribed: boolean | null; isLoading: boolean } = { isSubscribed: true, isLoading: false };

jest.mock("@clerk/expo", () => ({ useAuth: () => mockAuth }));
jest.mock("@/contexts/SubscriptionContext", () => ({ useSubscription: () => mockSubscription }));
jest.mock("@/lib/authCache", () => {
  const cache = jest.requireActual<typeof import("@/test-support/mocked-auth-hint")>("@/test-support/mocked-auth-hint").mockedAuthHint();
  cache.getCachedAuthState.mockImplementation(async () => mockHint.state);
  return cache;
});
const mockStored: { value: { owner: string; pass: string; rotatesAt: number } | null } = { value: null };
const mockForget = jest.fn(async () => {
  mockStored.value = null;
});
const mockFetchPass = jest.fn(async () => ({ pass: "p1", rotatesAt: Date.now() + 60_000 }));
jest.mock("@/lib/access-pass", () => {
  const { storage } = jest.requireActual<typeof import("@/lib/device-storage")>("@/lib/device-storage");
  const forget = storage(() => mockForget());
  return {
    accessPassLoaded: () => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(mockFetchPass),
    storedAccessPassFor: (owner: string) => ({
      read: storage(async () =>
        mockStored.value?.owner === owner ? { pass: mockStored.value.pass, rotatesAt: mockStored.value.rotatesAt } : null),
      write: (pass: { pass: string; rotatesAt: number }) => storage(async () => {
        mockStored.value = { owner, ...pass };
      }),
      forget,
    }),
    storedAccessPassForgotten: forget,
  };
});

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
  mockFetchPass.mockClear();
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
    expect(mockFetchPass).toHaveBeenCalledTimes(1);
    await expect(passForRead()).resolves.toBe("p1");
    expect(mockFetchPass).toHaveBeenCalledTimes(1);
  });

  it("gives free and signed-out users no pass", async () => {
    mockSubscription.isSubscribed = false;
    render();
    await expect(passForRead()).resolves.toBeUndefined();
    mockSubscription.isSubscribed = true;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    render();
    await expect(passForRead()).resolves.toBeUndefined();
    expect(mockFetchPass).not.toHaveBeenCalled();
  });

  it("on a cold start, waits for Clerk while the auth hint says someone is signed in, then fetches once", async () => {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    mockHint.state = { isSignedIn: true, timestamp: Date.now(), userId: "user_a" };
    render();
    await act(async () => {});
    const pending = passForRead();
    expect(mockFetchPass).not.toHaveBeenCalled();
    mockAuth.isLoaded = true;
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_a";
    render();
    await expect(pending).resolves.toBe("p1");
    expect(mockFetchPass).toHaveBeenCalledTimes(1);
  });

  it("does not wait for Clerk when the hint says nobody is signed in", async () => {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    mockHint.state = { isSignedIn: false, timestamp: Date.now() };
    render();
    await act(async () => {});
    expect(awaitsAccessPassSource()).toBe(false);
    await expect(passForRead()).resolves.toBeUndefined();
  });

  it("holds a cold start's reads until Clerk loads when the hint has expired", async () => {
    mockAuth.isLoaded = false;
    mockAuth.isSignedIn = false;
    mockAuth.userId = null;
    render();
    await act(async () => {});
    const read = passForRead();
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
    const read = passForRead();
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
      const read = passForRead();
      await act(async () => {
        jest.advanceTimersByTime(ACCESS_PASS_READY_TIMEOUT_MS);
      });
      await expect(read).resolves.toBeUndefined();
      expect(mockFetchPass).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("drops a read waiting on the hint when Clerk loads signed out", async () => {
    coldStart("user_a");
    render();
    await act(async () => {});
    const read = passForRead();
    mockAuth.isLoaded = true;
    render();
    await expect(read).resolves.toBeUndefined();
    expect(mockFetchPass).not.toHaveBeenCalled();
  });

  it("fetches for the user Clerk loads, not the one the hint named", async () => {
    coldStart("user_a");
    render();
    await act(async () => {});
    const stale = passForRead();
    mockAuth.isLoaded = true;
    mockAuth.isSignedIn = true;
    mockAuth.userId = "user_b";
    render();
    await expect(stale).resolves.toBeUndefined();
    await expect(passForRead()).resolves.toBe("p1");
    expect(mockFetchPass).toHaveBeenCalledTimes(1);
  });

  it("tells a read waiting for Clerk that nobody answered, not that it was refused, when Clerk loads another user", async () => {
    jest.useFakeTimers();
    try {
      coldStart("user_a");
      render();
      await act(async () => {});
      const problem = Effect.runPromise(Effect.flip(accessPass({ retry: true })).pipe(Effect.map((missing) => missing.problem)));
      mockAuth.isLoaded = true;
      mockAuth.isSignedIn = true;
      mockAuth.userId = "user_b";
      render();
      await act(async () => {});
      await expect(problem).resolves.toBe("unreachable");
    } finally {
      jest.useRealTimers();
    }
  });

  it("forgets the pass when the user changes", async () => {
    render();
    await passForRead();
    mockAuth.userId = "user_b";
    render();
    await act(async () => {});
    expect(mockFetchPass).toHaveBeenCalledTimes(2);
  });
});

describe("the pass kept across restarts", () => {
  it.each(["expiry", "sign-out"])("stops using the held pass on %s even while Clerk is starting", async (event) => {
    const { authSignedOut } = jest.requireMock("@/lib/authCache");
    jest.useFakeTimers();
    try {
      mockAuth.isLoaded = false;
      mockHint.state = { isSignedIn: true, userId: "user_a", timestamp: Date.now() - 7 * 86_400_000 + 5000 };
      mockStored.value = { owner: "user_a", pass: "kept", rotatesAt: Date.now() + 60_000 };
      render();
      await act(async () => {});
      await expect(passForRead()).resolves.toBe("kept");
      await act(async () => {
        if (event === "expiry") await jest.advanceTimersByTimeAsync(5001);
        else authSignedOut.set(true);
      });
      await expect(passForRead()).resolves.toBeUndefined();
      if (event === "sign-out") expect(mockStored.value).toBeNull();
      expect(mockFetchPass).not.toHaveBeenCalled();
    } finally {
      await act(async () => { authSignedOut.set(false); });
      jest.useRealTimers();
    }
  });

  it("uses the stored pass until it rotates, without fetching or waiting for Clerk", async () => {
    mockAuth.isLoaded = false;
    mockHint.state = { isSignedIn: true, timestamp: Date.now(), userId: "user_a" };
    mockStored.value = { owner: "user_a", pass: "kept", rotatesAt: Date.now() + 60 * 60_000 };
    render();
    await act(async () => {});
    await expect(passForRead()).resolves.toBe("kept");
    expect(mockFetchPass).not.toHaveBeenCalled();
  });

  it("does not use another user's stored pass, and stores the one it fetches", async () => {
    mockStored.value = { owner: "user_b", pass: "theirs", rotatesAt: Date.now() + 60 * 60_000 };
    render();
    await act(async () => {});
    await expect(passForRead()).resolves.toBe("p1");
    expect(mockStored.value).toMatchObject({ owner: "user_a", pass: "p1" });
  });

  it("fetches a new pass once the stored one has rotated", async () => {
    mockStored.value = { owner: "user_a", pass: "old", rotatesAt: Date.now() - 1 };
    render();
    await act(async () => {});
    await expect(passForRead()).resolves.toBe("p1");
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

  it("logs a stored pass it could not forget", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const locked = new Error("keychain locked");
    mockForget.mockRejectedValueOnce(locked);
    mockSubscription.isSubscribed = false;
    render();
    await act(async () => {});
    expect(warn.mock.calls).toEqual([["[access-pass] Could not forget the stored pass", locked]]);
    warn.mockRestore();
  });
});
