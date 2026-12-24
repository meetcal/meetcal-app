import { ATHLETE_FALLBACK_DELAY_MS, useShownAthlete } from "@/hooks/useShownAthlete";
import React, { useState } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

type Athlete = { memberId: string; name: string };
const ANNA = { memberId: "1", name: "Anna" };
const BETH = { memberId: "2", name: "Beth" };
const CARA = { memberId: "3", name: "Cara" };

let selectedKey: string | null = null;
let select: (key: string | null) => void = () => {};
let shown: Athlete | null = null;
let isAutomatic = false;

function Probe({ athletes, fallback }: { athletes: Athlete[]; fallback?: Athlete }) {
  const [key, setKey] = useState<string | null>(null);
  selectedKey = key;
  select = setKey;
  ({ athlete: shown, isAutomatic } = useShownAthlete({ athletes, selectedKey: key, onSelect: setKey, fallback }));
  return null;
}

let tree: ReactTestRenderer;
const show = (athletes: Athlete[], fallback?: Athlete) => {
  act(() => {
    if (tree) tree.update(<Probe athletes={athletes} fallback={fallback} />);
    else tree = create(<Probe athletes={athletes} fallback={fallback} />);
  });
};
const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  act(() => tree.unmount());
  tree = undefined as unknown as ReactTestRenderer;
  jest.useRealTimers();
});

describe("useShownAthlete", () => {
  it("tells a tapped athlete from one the list chose", () => {
    show([ANNA, BETH]);
    expect(isAutomatic).toBe(true);
    act(() => select("2_Beth"));
    expect(isAutomatic).toBe(false);
    show([ANNA]);
    wait(ATHLETE_FALLBACK_DELAY_MS);
    expect(shown).toBe(ANNA);
    expect(isAutomatic).toBe(true);
  });

  it("selects the first athlete at once when nothing was selected", () => {
    show([ANNA, BETH]);
    expect(shown).toBe(ANNA);
    expect(selectedKey).toBe("1_Anna");
  });

  it("prefers the athlete the screen was opened for", () => {
    show([ANNA, BETH], BETH);
    expect(shown).toBe(BETH);
    expect(selectedKey).toBe("2_Beth");
  });

  it("keeps the selected athlete through a new order and a filter that still lists them", () => {
    show([ANNA, BETH, CARA]);
    act(() => select("2_Beth"));
    show([CARA, BETH]);
    wait(ATHLETE_FALLBACK_DELAY_MS);
    expect(shown).toBe(BETH);
  });

  it("waits before moving to the first match when a filter drops the selected athlete", () => {
    show([ANNA, BETH, CARA]);
    show([BETH, CARA]);
    wait(ATHLETE_FALLBACK_DELAY_MS - 1);
    expect(shown).toBe(ANNA);
    show([CARA]);
    wait(ATHLETE_FALLBACK_DELAY_MS - 1);
    expect(shown).toBe(ANNA);
    wait(1);
    expect(shown).toBe(CARA);
    expect(selectedKey).toBe("3_Cara");
  });

  it("shows nobody while no athlete matches", () => {
    show([ANNA]);
    show([]);
    wait(ATHLETE_FALLBACK_DELAY_MS);
    expect(shown).toBeNull();
    show([ANNA]);
    expect(shown).toBe(ANNA);
  });
});
