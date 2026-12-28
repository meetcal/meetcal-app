import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getMockAthletesWithSession,
  getMockSchedule,
  isMockedMeet,
} from "@/config/dev-mock-meet";
import type * as DevMockMeet from "@/config/dev-mock-meet";
import { promised } from "@/test-support/promising";

const MEET = "Mock Meet";

describe("dev mock meet hydration", () => {
  it("resolves concurrent reads to the persisted meet (no hydration race)", async () => {
    await AsyncStorage.setItem("@dev_mock_meet", "Race Meet");

    const answers = await Promise.all([
      promised(isMockedMeet("Race Meet")),
      promised(isMockedMeet("Another Meet")),
      promised(isMockedMeet("Race Meet")),
    ]);

    expect(answers).toEqual([true, false, true]);
  });
});

describe("switching the mock meet on", () => {
  it("wins over a stored answer that was still being read", async () => {
    let stored: (meet: string) => void = () => {};
    jest.mocked(AsyncStorage.getItem).mockReturnValueOnce(new Promise((resolve) => (stored = resolve)));
    await jest.isolateModulesAsync(async () => {
      const fresh = jest.requireActual<typeof DevMockMeet>("@/config/dev-mock-meet");
      const answer = promised(fresh.isMockedMeet("Chosen Meet"));
      await promised(fresh.mockMeetEnabled("Chosen Meet"));
      stored("Older Meet");
      await expect(answer).resolves.toBe(true);
    });
  });
});

describe("getMockSchedule", () => {
  it("builds 3 days of sessions with sequential session numbers", () => {
    const schedule = getMockSchedule(MEET);

    expect(schedule).toHaveLength(3);

    const numbers = schedule.flatMap((day) =>
      day.sessions.map((s) => s.number),
    );
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    schedule.forEach((day) => {
      expect(day.sessions).toHaveLength(3);
      expect(day.fullDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });
});

describe("getMockAthletesWithSession", () => {
  it("filters by session number and platform", () => {
    const filtered = getMockAthletesWithSession(MEET, 1, "Red");

    expect(filtered.length).toBeGreaterThan(0);
    filtered.forEach((athlete) => {
      expect(athlete.session?.number).toBe(1);
      expect(athlete.session?.platform).toBe("Red");
    });
  });

  it("returns every generated athlete when no filters are given", () => {
    const all = getMockAthletesWithSession(MEET);
    const forSession1 = getMockAthletesWithSession(MEET, 1);

    expect(all.length).toBeGreaterThan(forSession1.length);
    forSession1.forEach((athlete) => {
      expect(athlete.session?.number).toBe(1);
    });
  });
});
