import { promised } from "@/lib/effects";
import React from "react";
import { act, create } from "react-test-renderer";

import { useScheduleTimedSessions } from "@/hooks/saved-sessions/useScheduleTimedSessions";
import { SyncManager } from "@/lib/database/sync-manager";
import type { SavedSession } from "@/lib/saved-sessions-store";
import type { Schedule } from "@/types/schedule";
import { itemAt } from "@/test-support/checked-access";
import { flushEffects } from "@/test-support/async";
import { mockServerSchedule, mockStoredSchedule } from "@/test-support/mocked-schedules";

jest.mock("@/lib/database/meet-data-reads", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleReads);
jest.mock("@/lib/api/meets-api", () => jest.requireActual<typeof import("@/test-support/mocked-schedules")>("@/test-support/mocked-schedules").mockedScheduleRequests);
jest.mock("@/lib/networkUtils", () => ({
  onReconnect: jest.fn(() => () => {}),
  isNetworkAvailable: async () => true,
}));

const MEET = "Test Meet" as never;

function scheduleAt(startTime: string): Schedule {
  return [
    {
      date: "June 20, 2099",
      fullDate: "2099-06-20",
      sessions: [
        {
          id: "s-12",
          number: 12,
          startTime,
          weighInTime: "",
          platforms: [{ platform: "Red", weightClass: "71kg", platformStartTime: startTime }],
        },
      ],
    },
  ] as unknown as Schedule;
}

const SAVED: SavedSession[] = [
  {
    id: "Test-Meet-12-Red",
    meet: MEET,
    sessionNumber: 12,
    platform: "Red",
    weightClass: "71kg",
    startTime: "9:00 AM",
    weighInTime: "7:00 AM",
    date: "2099-06-20",
  },
];

let captured: SavedSession[] = [];
function Harness() {
  const value = useScheduleTimedSessions(SAVED, MEET);
  React.useEffect(() => {
    captured = value;
  });
  return null;
}

describe("useScheduleTimedSessions follows the background schedule sync (#397)", () => {
  it("moves a saved session to the start time the periodic sync fetched", async () => {
    mockStoredSchedule.mockResolvedValue(scheduleAt("9:00 AM"));
    mockServerSchedule.mockResolvedValue(scheduleAt("9:00 AM"));
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<Harness />);
    });
    await flushEffects();
    expect(itemAt(captured, 0).startTime).toBe("9:00 AM");

    mockServerSchedule.mockResolvedValue(scheduleAt("11:00 AM"));
    await act(async () => {
      await promised(new SyncManager(MEET).syncIfNeeded());
    });
    await flushEffects();
    expect(itemAt(captured, 0).startTime).toBe("11:00 AM");

    await act(async () => {
      tree.unmount();
    });
  });
});
