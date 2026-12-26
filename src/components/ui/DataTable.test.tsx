import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { DataTable } from "@/components/ui/DataTable";
import { itemAt } from "@/test-support/checked-access";

void [ScrollView, StyleSheet, Text, View];

type FlashListCall = {
  data: unknown[];
  keyExtractor: (item: unknown, index: number) => string;
  renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
  extraData?: unknown;
};

const flashListCalls: FlashListCall[] = [];

jest.mock("@/components/ui/Button", () => ({ Button: () => null }));
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: false, hasChecked: true }) }));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: FlashListCall) => {
    flashListCalls.push(props);
    return null;
  },
}));

type Row = { id: number; name: string };

const COLUMNS = [
  { label: "Rank", width: 50 },
  { label: "Name", flex: 1 },
];

function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    name: `Athlete ${i}`,
  }));
}

let tree: ReactTestRenderer;

function renderTable(props: Partial<React.ComponentProps<typeof DataTable<Row>>>) {
  const renderRow = jest.fn((item: Row) => <Text>{item.name}</Text>);
  act(() => {
    tree = create(
      <DataTable
        columns={COLUMNS}
        subject="Rankings Table"
        onRetry={jest.fn()}
        data={makeRows(50)}
        renderRow={renderRow}
        keyExtractor={(item) => String(item.id)}
        {...props}
      />,
    );
  });
  return { tree, renderRow };
}

beforeEach(() => {
  flashListCalls.length = 0;
});

afterEach(() => act(() => tree.unmount()));

describe("DataTable", () => {
  it("mounts every row when not virtualized", () => {
    const { renderRow } = renderTable({});

    expect(renderRow).toHaveBeenCalledTimes(50);
    expect(flashListCalls).toHaveLength(0);
  });

  it("does not mount rows eagerly when virtualized", () => {
    const { renderRow } = renderTable({ virtualized: true });

    expect(renderRow).not.toHaveBeenCalled();
    expect(flashListCalls).toHaveLength(1);
    expect(itemAt(flashListCalls, 0).data).toHaveLength(50);
  });

  it("keeps the same row identity and content in the virtualized path", () => {
    renderTable({ virtualized: true });

    const { data, keyExtractor, renderItem } = itemAt(flashListCalls, 0);
    expect(keyExtractor(data[7], 7)).toBe("7");
    expect(renderItem({ item: data[7], index: 7 })).toBeTruthy();
  });

  it("keeps the row renderer stable and keys recycled cells on the theme", () => {
    const renderRow = jest.fn((item: Row) => <Text>{item.name}</Text>);
    const keyExtractor = (item: Row) => String(item.id);
    const rows = makeRows(50);
    const build = () => (
      <DataTable
        columns={COLUMNS}
        subject="Rankings Table"
        onRetry={jest.fn()}
        data={rows}
        renderRow={renderRow}
        keyExtractor={keyExtractor}
        virtualized
      />
    );
    act(() => {
      tree = create(build());
    });
    act(() => {
      tree.update(build());
    });

    expect(flashListCalls).toHaveLength(2);
    expect(itemAt(flashListCalls, 1).renderItem).toBe(itemAt(flashListCalls, 0).renderItem);
    expect(itemAt(flashListCalls, 0).extraData).toBeDefined();
    expect(itemAt(flashListCalls, 1).extraData).toBe(itemAt(flashListCalls, 0).extraData);
  });

  it("shows the empty message instead of a list when there are no rows", () => {
    const { renderRow } = renderTable({
      virtualized: true,
      data: [],
      emptyMessage: "No rankings available.",
    });

    expect(renderRow).not.toHaveBeenCalled();
    expect(flashListCalls).toHaveLength(0);
  });

  it("shows the error instead of a list when the fetch failed", () => {
    const { tree } = renderTable({
      virtualized: true,
      error: "TypeError: Network request failed",
    });

    expect(flashListCalls).toHaveLength(0);
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain("Couldn't Load the Rankings Table");
    expect(text).not.toContain("TypeError");
  });

  it("shows loading instead of a list while loading", () => {
    renderTable({ virtualized: true, loading: true });

    expect(flashListCalls).toHaveLength(0);
  });

  describe.each([false, true])("virtualized: %s", (virtualized) => {
    it.each([
      ["loading", { loading: true, error: "boom" }],
      ["error", { error: "boom", data: [] }],
      ["empty", { data: [] }],
      ["rows", {}],
    ])("names its %s state in its test ID", (state, props) => {
      const { tree } = renderTable({ ...props, virtualized });
      const ids = tree.root
        .findAll((node) => typeof node.type === "string" && node.props.testID !== undefined)
        .map((node) => node.props.testID);
      expect(ids).toEqual([`data-table-${state}`]);
    });
  });
});
