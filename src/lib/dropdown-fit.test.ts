import { DROPDOWN_GAP, DROPDOWN_MIN_HEIGHT, dropdownFit } from "./dropdown-fit";

describe("dropdownFit", () => {
  it("fills the room between the field and the keyboard", () => {
    expect(dropdownFit({ fieldBottom: 300, visibleBottom: 580 })).toEqual({
      maxHeight: 280 - 2 * DROPDOWN_GAP,
      scrollBy: 0,
    });
  });

  it("scrolls the page only by what the smallest list lacks", () => {
    expect(dropdownFit({ fieldBottom: 400, visibleBottom: 410 })).toEqual({
      maxHeight: DROPDOWN_MIN_HEIGHT,
      scrollBy: DROPDOWN_MIN_HEIGHT - 10 + 2 * DROPDOWN_GAP,
    });
  });
});
