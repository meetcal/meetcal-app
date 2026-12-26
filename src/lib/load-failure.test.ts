import { emptyLoadFailure, loadFailureCopy } from "@/lib/load-failure";
import { SubscriptionUnchecked } from "@/lib/subscription-unchecked";

describe("emptyLoadFailure", () => {
  it("is only a failure when nothing is shown", () => {
    expect(emptyLoadFailure({ shownCount: 3, hasNetwork: false, requestFailed: true })).toBeNull();
    expect(emptyLoadFailure({ shownCount: 0, hasNetwork: false, requestFailed: false })).toBe("offline");
    expect(emptyLoadFailure({ shownCount: 0, hasNetwork: true, requestFailed: true })).toBe("error");
    expect(emptyLoadFailure({ shownCount: 0, hasNetwork: true, requestFailed: false })).toBeNull();
  });
});

describe("loadFailureCopy", () => {
  it("tells offline apart from a failed request", () => {
    expect(loadFailureCopy("Schedule", true)).toEqual({
      title: "You're Offline",
      message: "The schedule isn't saved on this device yet. Connect to the internet and try again.",
    });
    expect(loadFailureCopy("Schedule", false)).toEqual({
      title: "Couldn't Load the Schedule",
      message: "Something went wrong while loading. Check your connection and try again.",
    });
  });

  it("names an unchecked subscription, not the connection, unless the device is offline", () => {
    const { message } = new SubscriptionUnchecked();
    const online = loadFailureCopy("Rankings Table", false, message);
    expect(online.title).toBe("Can't Confirm Your Subscription");
    expect(online.message).not.toMatch(/connection|internet/i);
    expect(loadFailureCopy("Rankings Table", true, message).title).toBe("You're Offline");
    expect(loadFailureCopy("Rankings Table", false, "Network request failed").message).toContain("Check your connection");
  });

  it("never reads as \"nothing published\"", () => {
    for (const isOffline of [true, false]) {
      const { title, message } = loadFailureCopy("Start List", isOffline);
      expect(`${title} ${message}`).not.toMatch(/published|no results|check back soon/i);
    }
  });
});
