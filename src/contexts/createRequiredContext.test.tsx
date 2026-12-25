import React from "react";
import { act, create } from "react-test-renderer";

import { createRequiredContext } from "@/contexts/createRequiredContext";

describe("createRequiredContext", () => {
  const [LiftProvider, useLift] = createRequiredContext<string | null>("Lift");
  let seen: string | null | undefined;

  function Reader() {
    const lift = useLift();
    React.useEffect(() => {
      seen = lift;
    });
    return null;
  }

  it.each(["snatch", null])("hands the provider's value to the hook (%s)", (value) => {
    act(() => {
      create(
        <LiftProvider value={value}>
          <Reader />
        </LiftProvider>,
      );
    });
    expect(seen).toBe(value);
  });

  it("throws outside its provider", () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      act(() => {
        create(<Reader />);
      }),
    ).toThrow("useLift must be used within a LiftProvider");
    errors.mockRestore();
  });
});
