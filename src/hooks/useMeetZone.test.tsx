import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { useMeetZone } from "@/hooks/useMeetZone";
import type { MeetZone, MeetZoneSource } from "@/utils/timezone";

describe("useMeetZone", () => {
  it("keeps its identity across a refresh that hands it an equal new object", () => {
    const seen: (MeetZone | null)[] = [];
    function Harness({ meet }: { meet: MeetZoneSource | null | undefined }) {
      seen.push(useMeetZone(meet));
      return null;
    }
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<Harness meet={{ time: { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" } }} />);
    });
    act(() => {
      renderer.update(<Harness meet={{ time: { timeZoneIdentifier: "America/New_York", abbreviation: "EDT" } }} />);
    });
    act(() => {
      renderer.update(<Harness meet={{ time: { timeZoneIdentifier: "America/Chicago", abbreviation: "CDT" } }} />);
    });
    act(() => {
      renderer.update(<Harness meet={undefined} />);
    });
    act(() => {
      renderer.update(
        <Harness
          meet={{
            time: { timeZone: "", timeZoneIdentifier: "America/New_York", abbreviation: "EDT" },
            timeZoneUnknown: true,
          }}
        />,
      );
    });

    expect(seen[0]).toEqual({ timeZoneIdentifier: "America/New_York", abbreviation: "EDT" });
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).toEqual({ timeZoneIdentifier: "America/Chicago", abbreviation: "CDT" });
    expect(seen[3]).toBeNull();
    expect(seen[4]).toBeNull();
  });
});
