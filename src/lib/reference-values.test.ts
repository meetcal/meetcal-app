import { formatReferenceKg, MISSING_REFERENCE_VALUE } from "./reference-values";

describe("formatReferenceKg", () => {
  it("shows a set record or standard in kilograms", () => {
    expect(formatReferenceKg(184)).toBe("184kg");
    expect(formatReferenceKg(102.5)).toBe("102.5kg");
  });

  it.each([0, -1, null, undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    "shows %p as missing",
    (value) => {
      expect(formatReferenceKg(value)).toBe(MISSING_REFERENCE_VALUE);
    },
  );

  it("uses an em dash for a missing value", () => {
    expect(MISSING_REFERENCE_VALUE).toBe("—");
  });
});
