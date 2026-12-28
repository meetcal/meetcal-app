import * as Effect from "effect/Effect";
import { act } from "react-test-renderer";

import RecordsScreen from "@/app/comp-data/records";
import type { FilterSection } from "@/components/ui/filters";
import { flushEffects } from "@/test-support/async";
import { renderTree } from "@/test-support/render";

let mockSections: ((filters: Record<string, string>) => FilterSection[]) | null = null;
let mockFederations: Effect.Effect<string[], Error> = Effect.succeed([]);
const mockAgeGroups = jest.fn((_federation: string) => Effect.succeed(["Senior", "Junior"]));

jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("@/components/ui/SubscriptionGate", () => jest.requireActual("@/test-support/open-subscription-gate"));
jest.mock("@/components/ui/FilterBar", () => ({ FilterBar: () => null }));
jest.mock("@/components/comp-data/RecordsTable", () => ({ RecordsTable: () => null }));
jest.mock("@/components/ui/filters", () => ({
  GenericFilterModal: ({ sections }: { sections: typeof mockSections }) => {
    mockSections = sections;
    return null;
  },
}));
jest.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ currentTheme: "light" }) }));
jest.mock("@/hooks/useScreenInsets", () => ({ useScreenHorizontalInsets: () => ({}) }));
jest.mock("@/lib/database/fetch-records", () => ({
  ...jest.requireActual("@/lib/database/fetch-records"),
  recordFederations: jest.requireActual<typeof import("effect/Effect")>("effect/Effect").suspend(() => mockFederations),
  ageGroupsOfFederation: (federation: string) => mockAgeGroups(federation),
}));
jest.mock("@/hooks/useMutableResource", () => ({
  useMutableResource: ({ initialData }: { initialData: unknown }) => ({ data: initialData, isInitialLoading: false, error: null, refresh: jest.fn() }),
}));

const federationsOffered = () =>
  mockSections?.({ federation: "USAW" }).find(({ id }) => id === "federation")?.options.map(({ value }) => value);

it("offers every federation in the filter, and the age groups of the one picked", async () => {
  mockFederations = Effect.succeed(["USAW", "IWF"]);
  renderTree(<RecordsScreen />);
  await flushEffects();
  expect(federationsOffered()).toEqual(["USAW", "IWF"]);

  await act(async () => mockSections?.({ federation: "IWF" }));
  await flushEffects();
  expect(mockAgeGroups).toHaveBeenCalledWith("IWF");
  expect(mockSections?.({ federation: "IWF" }).find(({ id }) => id === "ageGroup")?.options.map(({ value }) => value)).toEqual(
    expect.arrayContaining(["Senior", "Junior"]),
  );
});

it("keeps offering the default federation when the list cannot be read", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const down = new Error("down");
  mockFederations = Effect.fail(down);
  renderTree(<RecordsScreen />);
  await flushEffects();
  expect(federationsOffered()).toEqual(["USAW"]);
  expect(error).toHaveBeenCalledWith("Failed to fetch record federations", down);
  error.mockRestore();
});
