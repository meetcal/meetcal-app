import { setWithinLimit } from "./bounded-map";

it("drops the entries written longest ago once it is past the limit", () => {
  const map = new Map([["a", 1], ["b", 2]]);
  setWithinLimit(map, "a", 3, 2);
  setWithinLimit(map, "c", 4, 2);
  expect([...map]).toEqual([["a", 3], ["c", 4]]);
});
