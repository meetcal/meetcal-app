import { noEstimatesCopy, staleEstimatesNote } from "@/lib/attempt-estimator-copy";

describe("noEstimatesCopy", () => {
  it("tells an offline user the session is not downloaded", () => {
    expect(noEstimatesCopy("offline")).toEqual({
      title: "You're Offline",
      message: "This session isn't downloaded. Connect to the internet and try again.",
    });
  });

  it("tells a failed load apart from an empty session", () => {
    expect(noEstimatesCopy("failed").title).toBe("Couldn't Load Estimates");
    expect(noEstimatesCopy("unchecked").title).toBe("Can't Confirm Your Subscription");
    expect(noEstimatesCopy(null)).toEqual({
      title: "No Athletes in This Session",
      message: "The start list has no athletes for this session and platform yet.",
    });
  });
});

describe("staleEstimatesNote", () => {
  it("says why the downloaded estimates were not refreshed", () => {
    expect(staleEstimatesNote("offline")).toBe("Offline. Showing downloaded data.");
    expect(staleEstimatesNote("failed")).toBe("Couldn't refresh. Showing downloaded data.");
  });
});
