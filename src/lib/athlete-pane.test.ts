import {
  ATHLETE_LIST_MAX_WIDTH,
  ATHLETE_PANE_MIN_USABLE_WIDTH,
  athletePaneLayout,
} from "@/lib/athlete-pane";

const DUO_BAND = 84;
const LISTED = { hasAthletes: true };

describe("athletePaneLayout", () => {
  it("splits an unfolded Duo at the middle of its window, whichever side its band is on", () => {
    expect(athletePaneLayout({ windowWidth: 951, insetLeft: 0, insetRight: DUO_BAND }, LISTED)).toEqual({
      showsPane: true,
      listWidth: 475.5,
    });
    expect(athletePaneLayout({ windowWidth: 951, insetLeft: DUO_BAND, insetRight: 0 }, LISTED)).toEqual({
      showsPane: true,
      listWidth: 391.5,
    });
  });

  it("keeps one column on a phone, a folded Duo and a Duo on its narrow side", () => {
    for (const windowWidth of [393, 466, 669]) {
      expect(athletePaneLayout({ windowWidth, insetLeft: 0, insetRight: DUO_BAND }, LISTED).showsPane).toBe(false);
    }
  });

  it("measures the usable width, not the window", () => {
    const windowWidth = ATHLETE_PANE_MIN_USABLE_WIDTH + DUO_BAND;
    expect(athletePaneLayout({ windowWidth, insetLeft: 0, insetRight: DUO_BAND }, LISTED).showsPane).toBe(true);
    expect(athletePaneLayout({ windowWidth: windowWidth - 1, insetLeft: 0, insetRight: DUO_BAND }, LISTED).showsPane).toBe(false);
  });

  it("caps the list on a wide window so the pane gets the rest", () => {
    expect(athletePaneLayout({ windowWidth: 1210, insetLeft: 0, insetRight: 0 }, LISTED).listWidth).toBe(
      ATHLETE_LIST_MAX_WIDTH,
    );
  });

  it("keeps one column until there is an athlete to show beside it", () => {
    const span = { windowWidth: 951, insetLeft: 0, insetRight: DUO_BAND };
    expect(athletePaneLayout(span, { hasAthletes: false }).showsPane).toBe(false);
  });
});
