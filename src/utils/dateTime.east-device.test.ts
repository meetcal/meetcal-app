/**
 * @jest-environment-options {"deviceTimeZone": "Pacific/Auckland"}
 */
import { formatIsoDateTitle, meetCalendarDateAnchor } from "@/utils/dateTime";

describe("dateTime on a device far east of the meet", () => {
  it("runs on Pacific/Auckland", () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("Pacific/Auckland");
    expect(new Date(2026, 5, 20).toISOString()).toBe("2026-06-19T12:00:00.000Z");
  });

  it("anchors a meet date so a US meet zone still reads the same day", () => {
    const anchor = meetCalendarDateAnchor("2026-06-20")!;
    for (const timeZone of ["America/Denver", "America/Los_Angeles", "Pacific/Honolulu"]) {
      expect(anchor.toLocaleDateString("en-US", { timeZone, day: "numeric" })).toBe("20");
    }
  });

  it("titles an ISO date without reading it as device-local", () => {
    expect(formatIsoDateTitle("2026-06-20")).toBe("Saturday, Jun 20");
    expect(formatIsoDateTitle("2026-12-31")).toBe("Thursday, Dec 31");
  });
});
