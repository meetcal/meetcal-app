import React from "react";
import { act, create } from "react-test-renderer";

import { LoadFailureState } from "@/components/ui/LoadFailureState";

it.each([
  [true, "You're Offline"],
  [false, "Couldn't Load the Club List"],
])("offers Retry, offline or not (offline: %s)", (isOffline, title) => {
  const onRetry = jest.fn();
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<LoadFailureState subject="Club List" isOffline={isOffline} onRetry={onRetry} />);
  });
  expect(JSON.stringify(tree.toJSON())).toContain(title);
  act(() => {
    tree.root.findByProps({ title: "Retry" }).props.onPress();
  });
  expect(onRetry).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
