import AsyncStorage from "@react-native-async-storage/async-storage";

import { clearHttpValidatorCache } from "@/lib/api/revalidated-reads";
import { jsonTransportStub } from "@/test-support/json-transport-stub";
import { setApiTransportForTests } from "@/lib/api/transport";
import { scheduleResource } from "@/lib/database/schedule-resource";
import { itemAt } from "@/test-support/checked-access";
import { subscribeTestUser } from "@/test-support/subscriber";

beforeEach(subscribeTestUser);

jest.mock("@/config/dev-mock-meet", () => ({
  isMockedMeet: () => jest.requireActual<typeof import("effect/Effect")>("effect/Effect").succeed(false),
  getMockSchedule: jest.fn(() => []),
  getMockAthletesWithSession: jest.fn(() => []),
}));

const SCHEDULE_ROWS = [
  {
    date: "2099-06-20",
    platform: "Red",
    session_id: 1,
    start_time: "10:00:00",
    weigh_in_time: "08:00:00",
    weight_class: "71kg",
  },
];

let requests: string[] = [];

beforeEach(async () => {
  requests = [];
  clearHttpValidatorCache();
  await AsyncStorage.clear();
  const stub = jsonTransportStub((path) => {
    requests.push(path);
    if (path === "/meets/schedule") return SCHEDULE_ROWS;
    throw new Error(`unexpected ${path}`);
  });
  setApiTransportForTests(jest.fn(stub));
});

describe("a schedule read's requests", () => {
  it("costs one /meets/schedule request, with no /meets/details companion", async () => {
    const { data: schedule } = await scheduleResource.revalidate("Cached Meet");

    expect(requests).toEqual(["/meets/schedule"]);
    expect(schedule).toHaveLength(1);
    expect(itemAt(schedule, 0).fullDate).toBe("2099-06-20");
  });

  it("shares one request between readers that ask at the same time, and asks again afterwards", async () => {
    await Promise.all([scheduleResource.revalidate("Shared Meet"), scheduleResource.revalidate("Shared Meet")]);
    expect(requests).toEqual(["/meets/schedule"]);
    await scheduleResource.revalidate("Shared Meet");
    expect(requests).toEqual(["/meets/schedule", "/meets/schedule"]);
  });
});

afterAll(() => {
  setApiTransportForTests(null);
});
