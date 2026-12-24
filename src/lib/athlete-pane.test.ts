import {
  ATHLETE_LIST_MAX_WIDTH,
  ATHLETE_PANE_MIN_USABLE_WIDTH,
  athletePaneLayout,
} from "@/lib/athlete-pane";

const DUO_BAND = 84;

describe("athletePaneLayout", () => {
  it("splits an unfolded Duo at the middle of its window, whichever side its band is on", () => {
    expect(athletePaneLayout({ windowWidth: 941, insetLeft: 0, insetRight: DUO_BAND })).toEqual({
      showsPane: true,
      listWidth: 470.5,
    });
    expect(athletePaneLayout({ windowWidth: 941, insetLeft: DUO_BAND, insetRight: 0 })).toEqual({
      showsPane: true,
      listWidth: 386.5,
    });
  });

  it("keeps one column on a phone, a folded Duo and a Duo on its narrow side", () => {
    for (const windowWidth of [393, 466, 662]) {
      expect(athletePaneLayout({ windowWidth, insetLeft: 0, insetRight: DUO_BAND }).showsPane).toBe(false);
    }
  });

  it("measures the usable width, not the window", () => {
    const windowWidth = ATHLETE_PANE_MIN_USABLE_WIDTH + DUO_BAND;
    expect(athletePaneLayout({ windowWidth, insetLeft: 0, insetRight: DUO_BAND }).showsPane).toBe(true);
    expect(athletePaneLayout({ windowWidth: windowWidth - 1, insetLeft: 0, insetRight: DUO_BAND }).showsPane).toBe(false);
  });

  it("caps the list on a wide window so the pane gets the rest", () => {
    expect(athletePaneLayout({ windowWidth: 1210, insetLeft: 0, insetRight: 0 }).listWidth).toBe(
      ATHLETE_LIST_MAX_WIDTH,
    );
  });
});
