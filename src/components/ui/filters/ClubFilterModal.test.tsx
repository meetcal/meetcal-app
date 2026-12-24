import React from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { act, create } from "react-test-renderer";
import ClubFilterModal from "@/components/ui/filters/ClubFilterModal";
import { STARRED_CLUBS_FILTER } from "@/lib/start-list-utils";
import type { LiftResult } from "@/data/types/athletes";
import { itemAt } from "@/test-support/checked-access";

void [Modal, Platform, Pressable, StyleSheet, Text, TextInput, View];

type FlashListCall = {
  data: readonly string[];
  keyExtractor: (item: string, index: number) => string;
  renderItem: (info: { item: string; index: number }) => React.ReactNode;
  ListHeaderComponent: React.ReactNode;
};

const flashListCalls: FlashListCall[] = [];

jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: FlashListCall) => {
    flashListCalls.push(props);
    return null;
  },
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

function makeAthletes(clubCount: number): LiftResult[] {
  return Array.from({ length: clubCount }, (_, i) => ({
    memberId: String(i),
    name: `Athlete ${i}`,
    club: `Club ${String(i).padStart(3, "0")}`,
  })) as unknown as LiftResult[];
}

function renderModal(props: Partial<React.ComponentProps<typeof ClubFilterModal>> = {}) {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(
      <ClubFilterModal
        visible
        onClose={jest.fn()}
        athletes={makeAthletes(500)}
        starredClubs={[]}
        onToggleStarredClub={jest.fn()}
        selectedClub=""
        onSelectClub={jest.fn()}
        {...props}
      />,
    );
  });
  return tree;
}

function renderToJson(node: React.ReactNode): string {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<>{node}</>);
  });
  return JSON.stringify(tree.toJSON());
}

beforeEach(() => {
  flashListCalls.length = 0;
});

describe("ClubFilterModal", () => {
  it("hands every club to the list without mounting a row per club", () => {
    renderModal();

    expect(flashListCalls).toHaveLength(1);
    expect(itemAt(flashListCalls, 0).data).toHaveLength(500);
  });

  it("orders favorites and other clubs by the same device locale, once per club", () => {
    const favorites = ["Zürich", "Élan"];
    const others = ["Alamo", "Ålesund", "alamo"];
    const clubs = [...others, ...favorites, "Élan", ""];
    const athletes = makeAthletes(clubs.length).map((row, index) => ({
      ...row,
      club: itemAt(clubs, index),
    }));
    renderModal({ athletes, starredClubs: favorites });

    const byName = (a: string, b: string) => a.localeCompare(b);
    expect(itemAt(flashListCalls, 0).data).toEqual([
      ...favorites.sort(byName),
      ...others.sort(byName),
    ]);
  });

  it("keys rows by club name and renders the club it was handed", () => {
    renderModal();

    const { data, keyExtractor, renderItem } = itemAt(flashListCalls, 0);
    expect(keyExtractor(itemAt(data, 0), 0)).toBe("Club 000");

    expect(renderToJson(renderItem({ item: "Club 000", index: 0 }))).toContain(
      "Club 000",
    );
  });

  it("keeps the fixed rows in the list header rather than in the data", () => {
    renderModal({ starredClubs: ["Club 001"] });

    const { data, ListHeaderComponent } = itemAt(flashListCalls, 0);
    expect(data).not.toContain(STARRED_CLUBS_FILTER);
    const headerJson = renderToJson(ListHeaderComponent);
    expect(headerJson).toContain("All Clubs");
    expect(headerJson).toContain("Favorites");
  });

  it("offers starring as an action on the row, which a screen reader focuses whole", () => {
    const onToggleStarredClub = jest.fn();
    renderModal({ starredClubs: ["Club 001"], onToggleStarredClub });

    const { renderItem } = itemAt(flashListCalls, 0);
    let row!: ReturnType<typeof create>;
    act(() => {
      row = create(<>{renderItem({ item: "Club 001", index: 1 })}</>);
    });
    const button = row.root.findByProps({ accessibilityLabel: "Club 001, starred" });
    expect(button.props.accessibilityActions).toEqual([
      { name: "toggleStar", label: "Unstar club" },
    ]);
    act(() => {
      button.props.onAccessibilityAction({ nativeEvent: { actionName: "toggleStar" } });
    });
    expect(onToggleStarredClub).toHaveBeenCalledWith("Club 001");
    expect(row.root.findAllByProps({ accessibilityLabel: "Unstar Club 001" }).length)
      .toBeGreaterThan(0);
  });

  it("omits the favorites row when nothing is starred", () => {
    renderModal({ starredClubs: [] });

    const headerJson = renderToJson(itemAt(flashListCalls, 0).ListHeaderComponent);
    expect(headerJson).toContain("All Clubs");
    expect(headerJson).not.toContain("Favorites");
  });
});

describe("screen reader selection state of the fixed rows", () => {
  function headerRows(selectedClub: string) {
    renderModal({ selectedClub, starredClubs: ["Club 001"] });
    const header = flashListCalls.at(-1)?.ListHeaderComponent;
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<>{header}</>);
    });
    return tree.root.findAll(
      (node) => node.props?.accessibilityRole === "button" && typeof node.props.onPress === "function",
    );
  }

  it("marks All Clubs or Favorites as the selected option", () => {
    const rows = headerRows("");
    const allClubs = itemAt(rows, 0);
    const favorites = itemAt(rows, 1);
    expect(allClubs.props.accessibilityState).toEqual({ selected: true });
    expect(favorites.props.accessibilityState).toEqual({ selected: false });

    const rowsAgain = headerRows(STARRED_CLUBS_FILTER);
    const allAgain = itemAt(rowsAgain, 0);
    const favoritesAgain = itemAt(rowsAgain, 1);
    expect(allAgain.props.accessibilityState).toEqual({ selected: false });
    expect(favoritesAgain.props.accessibilityState).toEqual({ selected: true });
  });
});
