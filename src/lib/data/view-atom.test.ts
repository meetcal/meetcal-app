import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { viewAtom } from "./view-atom";

describe("viewAtom", () => {
  it("tells the screen about a changed field, not about a write that repeats what it shows", () => {
    const rows = ["A"];
    const view = viewAtom({ rows, loading: true });
    const registry = AtomRegistry.make();
    const shown = jest.fn();
    registry.subscribe(view, shown);

    registry.set(view, { rows, loading: true });
    expect(shown).not.toHaveBeenCalled();

    registry.set(view, { rows, loading: false });
    registry.set(view, { rows: ["A"], loading: false });
    expect(shown.mock.calls).toEqual([[{ rows, loading: false }], [{ rows: ["A"], loading: false }]]);
  });
});
