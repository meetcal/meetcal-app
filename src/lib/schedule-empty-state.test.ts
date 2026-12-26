import { noMeetState } from "@/lib/schedule-empty-state";

describe("noMeetState", () => {
  it("offers the meet picker whenever there are meets to pick", () => {
    expect(noMeetState({ hasMeets: true })).toMatchObject({ action: "choose-meet", actionLabel: "Choose a Meet" });
  });

  it("offers a refresh when there are no meets", () => {
    expect(noMeetState({ hasMeets: false })).toMatchObject({ title: "No Meets Available", action: "refresh" });
  });
});
