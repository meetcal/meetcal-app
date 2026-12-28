import * as Effect from "effect/Effect";
import { act } from "react-test-renderer";

import { MeetSelectionModal } from "@/components/schedule/MeetSelectionModal";
import { deferred, flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

jest.mock("@/lib/haptics", () => ({ lightImpact: jest.fn() }));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));

const NATIONALS = "National Championships";

const BUG = new TypeError("bug");

it.each<[string, () => Effect.Effect<void>, unknown[][]]>([
  ["finishes", () => Effect.void, []],
  ["hits a bug", () => Effect.die(BUG), [["Failed to select meet:", BUG]]],
])("takes one pick at a time, and another once the first %s", async (_case, end, logged) => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const answer = deferred();
  const onSelectMeet = jest.fn(() => Effect.promise(() => answer.promise).pipe(Effect.andThen(Effect.suspend(end))));
  const tree = renderTree(
    <MeetSelectionModal
      visible
      onClose={() => {}}
      meets={[{ id: "1", name: NATIONALS }]}
      selectedMeet={null}
      onSelectMeet={onSelectMeet}
      onRefresh={() => {}}
      isRefreshing={false}
      meetsState="ready"
    />,
  );
  const option = () => tree.root.findAll((node) => node.props.accessibilityLabel === `Select ${NATIONALS}` && node.props.onPress)[0]!;
  const pick = () => {
    act(() => {
      option().props.onPress();
    });
  };

  pick();
  pick();
  expect(onSelectMeet.mock.calls).toEqual([[NATIONALS]]);
  expect(option().props.disabled).toBe(true);

  answer.resolve();
  await flushEffects();
  expect(option().props.disabled).toBe(false);
  expect(error.mock.calls).toEqual(logged);
  pick();
  expect(onSelectMeet).toHaveBeenCalledTimes(2);
  error.mockRestore();
});
