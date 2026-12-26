import {
  getAnnouncementForVersion,
  parseSeenVersions,
} from "@/config/version-announcements";

describe("parseSeenVersions", () => {
  it("returns an empty list when nothing is stored", () => {
    expect(parseSeenVersions(null)).toEqual([]);
    expect(parseSeenVersions(undefined)).toEqual([]);
    expect(parseSeenVersions("")).toEqual([]);
  });

  it("returns the stored versions", () => {
    expect(parseSeenVersions('["6.1.0","6.2.0"]')).toEqual(["6.1.0", "6.2.0"]);
  });

  it("treats non-JSON as nothing seen instead of throwing", () => {
    expect(parseSeenVersions("6.1.0")).toEqual([]);
    expect(parseSeenVersions("{oops")).toEqual([]);
  });

  it("treats a non-array blob as nothing seen", () => {
    expect(parseSeenVersions('{"6.1.0":true}')).toEqual([]);
    expect(parseSeenVersions('"6.1.0"')).toEqual([]);
    expect(parseSeenVersions("null")).toEqual([]);
  });

  it("drops non-string entries", () => {
    expect(parseSeenVersions('["6.1.0",null,7,{"a":1}]')).toEqual(["6.1.0"]);
  });
});

describe("getAnnouncementForVersion", () => {
  it("names the Apple Watch app in the 6.5.0 announcement on iOS alone", () => {
    const features = [
      "An athlete's history beside the start list on wide screens",
      "Calendar reminders stay on when a session's time changes",
      "Downloaded meets work more reliably offline",
      "Bug fixes and performance improvements",
    ];
    expect(getAnnouncementForVersion("6.5.0", "ios")?.features).toEqual(["Apple Watch app with your saved sessions and the schedule", ...features]);
    expect(getAnnouncementForVersion("6.5.0", "android")?.features).toEqual(features);
  });

  it("shows the 6.4.0 announcement on every platform", () => {
    const features = [
      "Better Siri integration",
      "Faster start list sorting and filtering",
      "Calendar events update when a meet's schedule changes",
      "Bug fixes and performance improvements",
    ];
    expect(getAnnouncementForVersion("6.4.0", "ios")?.features).toEqual(features);
    expect(getAnnouncementForVersion("6.4.0", "android")?.features).toEqual(features);
  });

  it("shows the 6.3.0 announcement on every platform", () => {
    const message =
      "Better results for athletes with the same name\n\nBug fixes and performance improvements";
    expect(getAnnouncementForVersion("6.3.0", "ios")?.message).toBe(message);
    expect(getAnnouncementForVersion("6.3.0", "android")?.message).toBe(message);
  });

  it("shows an announcement without platforms everywhere", () => {
    expect(getAnnouncementForVersion("6.1.0", "ios")).not.toBeNull();
    expect(getAnnouncementForVersion("6.1.0", "android")).not.toBeNull();
  });

  it("has nothing for a version without an announcement", () => {
    expect(getAnnouncementForVersion("0.0.1", "ios")).toBeNull();
  });
});
