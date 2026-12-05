/**
 * @jest-environment-options {"deviceTimeZone": "America/Los_Angeles"}
 */
import { formatSessionDisplayDate } from "@/lib/start-list-utils";

describe("formatSessionDisplayDate on a Los Angeles device", () => {
  it("runs on a US device zone", () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("America/Los_Angeles");
    expect(new Date("2026-01-15").getDate()).toBe(14);
  });

  it("formats an ISO full date with no timezone without drifting a day", () => {
    expect(formatSessionDisplayDate(undefined, "2026-01-15")).toBe("Thu, Jan 15");
    expect(formatSessionDisplayDate(undefined, "2026-01-15T00:00:00")).toBe(
      "Thu, Jan 15",
    );
  });

  it("shows a non-ISO date as sent", () => {
    expect(formatSessionDisplayDate("January 15, 2026")).toBe("January 15, 2026");
  });
});
