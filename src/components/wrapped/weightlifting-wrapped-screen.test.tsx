import React from "react";
import {
  AccessibilityInfo,
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Share,
  StyleSheet,
  Text,
  TextInput,
} from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import WeightliftingWrappedScreen from "@/app/comp-data/weightlifting-wrapped";
import type { ApiWrappedAnswer, ApiWrappedStats } from "@/lib/api/wrapped-api";
import { NAME_SEARCH_DEBOUNCE_MS } from "@/lib/athlete-name-search";
import { showToast } from "@/lib/toast";
import { itemAt } from "@/test-support/checked-access";
import { deferred, flushEffects } from "@/test-support/async";

jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: jest.fn(),
}));
const useWindowDimensions = require("react-native/Libraries/Utilities/useWindowDimensions")
  .default as jest.Mock;
function setWidth(width: number) {
  useWindowDimensions.mockReturnValue({ width, height: 900, scale: 3, fontScale: 1 });
}

jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
const mockCapture = jest.fn<Promise<string>, []>();
const mockShareFile = jest.fn(async (_uri: string, _title: string) => {});
jest.mock("@/lib/share-image", () => ({
  viewCaptured: () => mockAttempted(() => mockCapture()),
  imageFileShared: (uri: string, title: string) => mockAttempted(() => mockShareFile(uri, title)),
}));
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: false, hasChecked: true }) }));
const mockAttempted = <A,>(work: () => Promise<A>) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(work);
type SearchResponse = { suggestions: string[] };
const mockSearch = jest.fn<Promise<SearchResponse>, [string]>();
const mockWrapped = jest.fn<Promise<ApiWrappedAnswer>, [string, number, boolean]>();
jest.mock("@/lib/api/results-api", () => ({ athleteSearch: (query: string) => mockAttempted(() => mockSearch(query)) }));
jest.mock("@/lib/api/wrapped-api", () => ({
  wrappedAnswer: (...args: [string, number, boolean]) => mockAttempted(() => mockWrapped(...args)),
}));

type Pending = { query: string; resolve: (response: SearchResponse) => void };
let pending: Pending[] = [];

function suggestionResponse(names: string[]): SearchResponse {
  return { suggestions: names };
}

let tree!: ReactTestRenderer;

function input() {
  return tree.root.findByType(TextInput);
}

function shownNames(): string[] {
  return ["John Smith", "Johnny Smithers"].filter(
    (name) =>
      tree.root.findAll(
        (n) => typeof n.type === "string" && n.props.children === name,
      ).length > 0,
  );
}

async function typeAndPause(text: string) {
  act(() => {
    input().props.onChangeText(text);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(NAME_SEARCH_DEBOUNCE_MS);
  });
}

async function answer(query: string, names: string[]) {
  const request = pending.find((p) => p.query === query);
  if (!request) throw new Error(`no request for ${query}`);
  await act(async () => {
    request.resolve(suggestionResponse(names));
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  setWidth(466);
  jest.mocked(showToast).mockClear();
  pending = [];
  mockSearch.mockReset();
  mockSearch.mockImplementation(
    (query: string) => new Promise<SearchResponse>((resolve) => pending.push({ query, resolve })),
  );
  mockWrapped.mockReset();
  mockWrapped.mockResolvedValue({ kind: "none", suggestions: [] });
  mockShareFile.mockClear();
  act(() => {
    tree = create(<WeightliftingWrappedScreen />, { createNodeMock: () => ({}) });
  });
});

afterEach(() => {
  act(() => {
    tree.unmount();
  });
  jest.useRealTimers();
});

describe("WeightliftingWrappedScreen name suggestions", () => {
  it("looks names up once per typing pause and shows them", async () => {
    await typeAndPause("john smi");
    expect(mockSearch.mock.calls).toEqual([["john smi"]]);
    await answer("john smi", ["John Smith", "Johnny Smithers"]);
    expect(shownNames()).toEqual(["John Smith", "Johnny Smithers"]);
  });

  it("a slow answer does not reopen the dropdown after the search was submitted", async () => {
    await typeAndPause("john smi");
    await act(async () => {
      await input().props.onSubmitEditing();
    });
    await answer("john smi", ["John Smith"]);
    expect(shownNames()).toEqual([]);
  });

  it("floats the names over the page, and a tap beside them closes the list", async () => {
    await typeAndPause("john smi");
    await answer("john smi", ["John Smith"]);
    const list = () => tree.root.findAll((n) => typeof n.type === "string" && n.props.testID === "wrapped-name-list");
    expect(StyleSheet.flatten(itemAt(list(), 0).props.style).position).toBe("absolute");

    act(() => {
      tree.root.findByProps({ testID: "wrapped-page" }).props.onPress();
    });
    expect(list()).toHaveLength(0);
    expect(input().props.value).toBe("john smi");
  });

  it("picking a year closes the list and keeps the name", async () => {
    await typeAndPause("john smi");
    await answer("john smi", ["John Smith"]);
    const lastYear = String(new Date().getFullYear() - 1);
    pickShown(lastYear);
    expect(shownNames()).toEqual([]);
    expect(input().props.value).toBe("john smi");
    expect(texts()).not.toContain("DID YOU MEAN…");
    await submitBox();
    expect(mockWrapped).toHaveBeenLastCalledWith("john smi", Number(lastYear), undefined);
  });

  it("picking a suggestion fills the box", async () => {
    await typeAndPause("john smi");
    await answer("john smi", ["John Smith", "Johnny Smithers"]);

    pickShown("John Smith");
    expect(input().props.value).toBe("John Smith");
    expect(shownNames()).toEqual([]);
  });
});

type WrappedAnswer = ApiWrappedAnswer;

function wrappedStats(overrides: Partial<ApiWrappedStats> = {}): ApiWrappedStats {
  return {
    totalWeightLifted: 1185,
    totalMeets: 1,
    makePercentage: 66.7,
    attemptsTaken: 6,
    bestSnatch: 95,
    bestCleanJerk: 205,
    bestTotal: 300,
    averageTotal: 300,
    topMeet: "Meet 2025-03-01",
    improvementFromFirst: null,
    longestMakeStreak: 2,
    favoriteAttempt: 1,
    yearRank: "Top 10%",
    ...overrides,
  };
}

function athleteAnswer(name: string, stats: ApiWrappedStats = wrappedStats()): WrappedAnswer {
  return { kind: "athlete", name, stats };
}

function wrappedAnswers(answer: WrappedAnswer) {
  mockWrapped.mockResolvedValue(answer);
}

async function startSearch(text: string) {
  act(() => {
    input().props.onChangeText(text);
  });
  await act(async () => {
    void input().props.onSubmitEditing();
  });
}

async function submit(text: string) {
  act(() => {
    input().props.onChangeText(text);
  });
  await submitBox();
}

async function submitBox() {
  await act(async () => {
    await input().props.onSubmitEditing();
  });
}

function texts(root = tree.root): string[] {
  return root.findAllByType(Text).flatMap((n) => {
    const c = n.props.children;
    return typeof c === "string" ? [c] : [];
  });
}

function pickShown(name: string) {
  const pick = itemAt(
    tree.root.findAll((n) => typeof n.props.onPress === "function" && n.props.accessibilityLabel === name),
    0,
  );
  act(() => {
    pick.props.onPress();
  });
}

describe("WeightliftingWrappedScreen athlete selection", () => {
  it("asks the server with the trimmed name and the selected year", async () => {
    await submit("  John Smith  ");
    expect(mockWrapped.mock.calls).toEqual([
      ["John Smith", new Date().getFullYear(), undefined],
    ]);
  });

  it("asks which athlete when several match, and the pick fills the box", async () => {
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Smith", "John Smith"], truncated: false });
    await submit("Smith");

    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(texts()).toEqual(expect.arrayContaining(["DID YOU MEAN…", "Jane Smith", "John Smith"]));
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info", message: "Several athletes match Smith. Pick one." }),
    );

    pickShown("Jane Smith");
    expect(input().props.value).toBe("Jane Smith");
    expect(texts()).not.toContain("DID YOU MEAN…");
  });

  it("closes the list of matches once the name is edited", async () => {
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Smith", "John Smith"], truncated: false });
    await submit("Smith");
    expect(texts()).toContain("DID YOU MEAN…");
    act(() => {
      input().props.onChangeText("Smit");
    });
    expect(texts()).not.toContain("DID YOU MEAN…");
    expect(shownNames()).toEqual([]);
  });

  it("closes the list of matches while the same name is searched again", async () => {
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Smith", "John Smith"], truncated: false });
    await submit("Smith");
    expect(texts()).toContain("DID YOU MEAN…");
    mockWrapped.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      void input().props.onSubmitEditing();
    });
    expect(mockWrapped).toHaveBeenCalledTimes(2);
    expect(texts()).not.toContain("DID YOU MEAN…");
  });

  it("asks for more of the name too when the matching athletes were cut", async () => {
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Doe"], truncated: true });
    await submit("an");

    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(texts()).toEqual(expect.arrayContaining(["DID YOU MEAN…", "Jane Doe"]));
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "info",
        message: expect.stringContaining("Many athletes match an"),
      }),
    );
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("type more of the name") }),
    );
  });

  it("resubmits the full WSO and age category choice and shows only the selected athlete's name", async () => {
    const year = new Date().getFullYear();
    const choice = "Jane Smith · Tennessee-Kentucky · Junior";
    const others = Array.from({ length: 8 }, (_, i) => `Jane Smith · Texas · Senior #${i + 1}`);
    wrappedAnswers({ kind: "ambiguous", names: [...others, choice], truncated: false });
    await submit("Jane Smith");
    const label = itemAt(tree.root.findAllByType(Text).filter((node) => node.props.children === choice), 0);
    expect(label.props.numberOfLines).toBeUndefined();
    pickShown(choice);

    wrappedAnswers(athleteAnswer("Jane Smith"));
    await submitBox();
    expect(mockWrapped).toHaveBeenLastCalledWith(choice, year, year);
    expect(texts()).toContain("JANE SMITH");
  });

  it("uses the submitted year for age choices when the first pick was only a name", async () => {
    const year = new Date().getFullYear() - 1;
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Smith", "John Smith"], truncated: false });
    await submit("Smith");
    pickShown("Jane Smith");
    pickShown(String(year));
    const junior = "Jane Smith · Florida · Junior";
    wrappedAnswers({ kind: "ambiguous", names: [junior, "Jane Smith · Florida · Youth"], truncated: false });
    await submitBox();
    pickShown(junior);
    wrappedAnswers(athleteAnswer("Jane Smith"));
    await submitBox();
    expect(mockWrapped).toHaveBeenLastCalledWith(junior, year, year);
  });

  it("keeps the original age category tied to the pick when changing recap years", async () => {
    const year = new Date().getFullYear();
    const choice = "Jane Smith · Florida · Junior";
    wrappedAnswers({ kind: "ambiguous", names: [choice, "Jane Smith · Georgia · Senior"], truncated: false });
    await submit("Jane Smith");
    pickShown(choice);
    pickShown(String(year - 1));
    expect(input().props.value).toBe(choice);
    wrappedAnswers(athleteAnswer("Jane Smith"));
    await submitBox();
    expect(mockWrapped).toHaveBeenLastCalledWith(choice, year - 1, year);
    expect(texts()).toContain(`BEST OF ${year - 1}`);
  });

  it("does not show a previous athlete’s Wrapped after the name was edited mid-request", async () => {
    const answer = deferred<WrappedAnswer>();
    mockWrapped.mockReturnValueOnce(answer.promise);
    act(() => { input().props.onChangeText("Jane Smith"); });
    await act(async () => { void input().props.onSubmitEditing(); });
    act(() => { input().props.onChangeText("Alex Smith"); });
    await act(async () => { answer.resolve(athleteAnswer("Jane Smith")); });
    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(input().props.value).toBe("Alex Smith");
    wrappedAnswers(athleteAnswer("Alex Smith"));
    await submitBox();
    expect(texts()).toContain("ALEX SMITH");
  });

  it("sends picked: false once the picked name is edited", async () => {
    const year = new Date().getFullYear();
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Smith", "John Smith"], truncated: false });
    await submit("Smith");
    pickShown("Jane Smith");

    await submit("Jane Smit");
    expect(mockWrapped).toHaveBeenLastCalledWith("Jane Smit", year, undefined);
  });

  it("an edit that lands back on the picked text is no longer a pick", async () => {
    const year = new Date().getFullYear();
    wrappedAnswers({ kind: "ambiguous", names: ["Jane Smith", "John Smith"], truncated: false });
    await submit("Smith");
    pickShown("Jane Smith");
    act(() => {
      input().props.onChangeText("Jane Smit");
    });
    act(() => {
      input().props.onChangeText("Jane Smith");
    });
    await submitBox();
    expect(mockWrapped).toHaveBeenLastCalledWith("Jane Smith", year, undefined);
  });

  it("asks for more of the name, not \"no results\", when too many athletes match", async () => {
    wrappedAnswers({ kind: "narrow" });
    await submit("an");

    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info", message: expect.stringContaining("Type more of the name") }),
    );
    expect(jest.mocked(showToast)).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("No results") }),
    );
  });

  it("does not build a Wrapped when the athlete's year has too many results", async () => {
    wrappedAnswers({ kind: "tooManyResults", name: "John Smith" });
    await submit("john smith");

    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("John Smith has more"),
      }),
    );
  });

  it("says no results when nobody matches", async () => {
    wrappedAnswers({ kind: "none", suggestions: [] });
    await submit("Nobody");

    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "info",
        message: `No results found for Nobody in ${new Date().getFullYear()}`,
      }),
    );
  });

  it("builds the Wrapped under the answer's name with the server's stats", async () => {
    wrappedAnswers(athleteAnswer("John Smith", wrappedStats({ topMeet: "Spring Open", yearRank: "Top 5%" })));
    await submit("john smith");
    expect(tree.root.findAllByType(FlatList)).toHaveLength(1);
    expect(texts()).toContain("JOHN SMITH");
    expect(texts()).toEqual(expect.arrayContaining(["Spring Open", "Top 5%"]));
  });

  it("sizes each slide to the room it is given, not to the window", async () => {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("john smith");
    const slideHeights = () =>
      tree.root
        .findAll((n) => typeof n.type === "string")
        .map((n) => StyleSheet.flatten(n.props.style))
        .filter((style) => style?.width === 466)
        .map((style) => style.height);
    expect(new Set(slideHeights())).toEqual(new Set([900]));
    act(() => {
      tree.root.findByType(FlatList).props.onLayout({ nativeEvent: { layout: { height: 820 } } });
    });
    expect(new Set(slideHeights())).toEqual(new Set([820]));
  });

  it("shows an error toast when the request fails", async () => {
    mockWrapped.mockRejectedValue(new Error("network"));
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await submit("John Smith");

    expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", message: "An unexpected error occurred" }),
    );
    error.mockRestore();
  });
});

describe("WeightliftingWrappedScreen search submit", () => {
  it("ignores the return key while a search is already running", async () => {
    let finish!: (answer: WrappedAnswer) => void;
    mockWrapped.mockImplementation(
      () => new Promise<WrappedAnswer>((resolve) => (finish = resolve)),
    );
    act(() => {
      input().props.onChangeText("John Smith");
    });
    await act(async () => {
      void input().props.onSubmitEditing();
      void input().props.onSubmitEditing();
    });
    expect(yearPill(new Date().getFullYear()).props.disabled).toBe(true);
    await act(async () => {
      void input().props.onSubmitEditing();
    });

    expect(mockWrapped).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ kind: "none", suggestions: [] });
    });
    expect(yearPill(new Date().getFullYear()).props.disabled).toBe(false);
    await act(async () => {
      void input().props.onSubmitEditing();
    });
    expect(mockWrapped).toHaveBeenCalledTimes(2);
  });

  it("says nothing about a search that is still running when the screen closes", async () => {
    let fail!: (reason: Error) => void;
    mockWrapped.mockImplementation(() => new Promise<WrappedAnswer>((_resolve, reject) => (fail = reject)));
    await startSearch("John Smith");
    expect(mockWrapped).toHaveBeenCalledTimes(1);
    act(() => {
      tree.unmount();
    });
    await act(async () => {
      fail(new Error("network"));
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  it("reports an answer it cannot show, and lets the next search run", async () => {
    const reported = jest.spyOn(console, "error").mockImplementation(() => {});
    mockWrapped.mockResolvedValueOnce({ kind: "athlete", name: "John Smith" } as unknown as WrappedAnswer);
    await submit("John Smith");
    expect(reported).toHaveBeenCalledWith("Error searching for a Wrapped:", expect.any(TypeError));
    expect(jest.mocked(showToast)).toHaveBeenCalledWith({ type: "error", message: "An unexpected error occurred" });

    await submit("John Smith");
    expect(mockWrapped).toHaveBeenCalledTimes(2);
    reported.mockRestore();
  });
});

describe("WeightliftingWrappedScreen share", () => {
  const poster = () => tree.root.findByProps({ testID: "wrapped-share-poster" });
  const posterReady = async () => {
    act(() => {
      poster().props.onLayout();
    });
    await flushEffects();
    expect(tree.root.findAllByProps({ testID: "wrapped-share-poster" })).toHaveLength(0);
  };

  const turnToRecap = () =>
    act(() => {
      tree.root.findByType(FlatList).props.onMomentumScrollEnd({
        nativeEvent: { contentOffset: { x: 6 * 466, y: 0 } },
      } as NativeSyntheticEvent<NativeScrollEvent>);
    });

  it("exports the selected page at its final value and reserves the full recap for the last page", async () => {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("John Smith");
    jest.spyOn(tree.root.findByType(FlatList).instance as FlatList, "scrollToIndex").mockImplementation(() => {});
    pickShown("Slide 2 of 7");
    pickShown("Share this page");
    expect(texts(poster())).toEqual(expect.arrayContaining(["John Smith", "Weight Lifted", "1,185kg"]));
    expect(texts(poster())).not.toContain("Snatch");
    mockCapture.mockRejectedValueOnce(new Error("capture failed"));
    const share = jest.spyOn(Share, "share");
    await posterReady();
    expect(share).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    share.mockRestore();

    pickShown("Share this page");
    mockCapture.mockResolvedValueOnce("file:///weight.png");
    await posterReady();
    expect(mockShareFile).toHaveBeenCalledWith("file:///weight.png", expect.any(String));

    pickShown("Slide 7 of 7");
    pickShown("Share your Wrapped");
    expect(texts(poster())).toEqual(expect.arrayContaining([
      "John Smith", "95kg", "205kg", "300kg", "66.7%", "1,185kg", "2", "1st", "1 meet",
    ]));
    mockCapture.mockResolvedValueOnce("file:///recap.png");
    await posterReady();
    expect(mockShareFile).toHaveBeenLastCalledWith("file:///recap.png", expect.any(String));
    expect(mockShareFile).toHaveBeenCalledTimes(2);
  });

  it("does not open the previous athlete's share sheet after closing Wrapped", async () => {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("John Smith");
    pickShown("Share this page");
    mockCapture.mockResolvedValueOnce("file:///previous.png");
    act(() => {
      poster().props.onLayout();
    });
    pickShown("Close Wrapped");
    await flushEffects();
    expect(mockShareFile).not.toHaveBeenCalled();
  });

  it("offers no text share when the recap's capture fails after closing Wrapped", async () => {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("John Smith");
    turnToRecap();
    pickShown("Share your Wrapped");
    mockCapture.mockRejectedValueOnce(new Error("capture failed"));
    const share = jest.spyOn(Share, "share");
    act(() => {
      poster().props.onLayout();
    });
    pickShown("Close Wrapped");
    await flushEffects();
    expect(share).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    share.mockRestore();
  });

  it("shows a toast when both the image share and the text fallback fail", async () => {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("John Smith");
    turnToRecap();
    mockCapture.mockRejectedValueOnce(new Error("capture failed"));
    const share = jest.spyOn(Share, "share").mockRejectedValueOnce(new Error("share failed"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    pickShown("Share your Wrapped");
    await posterReady();

    expect(share).toHaveBeenCalledTimes(1);
    expect(jest.mocked(showToast)).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" }),
    );
    warn.mockRestore();
    share.mockRestore();
  });
});

describe("WeightliftingWrappedScreen slide pager", () => {
  it("re-anchors the current slide when the window width changes", async () => {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("John Smith");
    const pager = () => tree.root.findByType(FlatList);
    const scrollToOffset = jest.spyOn(pager().instance as FlatList, "scrollToOffset");

    act(() => {
      pager().props.onMomentumScrollEnd({
        nativeEvent: { contentOffset: { x: 3 * 466, y: 0 } },
      } as NativeSyntheticEvent<NativeScrollEvent>);
    });
    expect(scrollToOffset).not.toHaveBeenCalled();

    setWidth(382);
    act(() => {
      tree.update(<WeightliftingWrappedScreen />);
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 3 * 382, animated: false });
  });
});

describe("WeightliftingWrappedScreen search page padding", () => {
  it("keeps its side padding when the side insets are zero", () => {
    const style = StyleSheet.flatten(tree.root.findByProps({ testID: "wrapped-page" }).props.style);
    expect(style.paddingLeft).toBe(28);
    expect(style.paddingRight).toBe(28);
  });
});

function yearPill(year: number) {
  return tree.root.find(
    (n) => typeof n.props.onPress === "function" && n.props.accessibilityLabel === String(year),
  );
}

describe("WeightliftingWrappedScreen search year", () => {
  it("labels the Wrapped with the year it searched, even if the year changes mid-search", async () => {
    const thisYear = new Date().getFullYear();
    const lastYear = thisYear - 1;
    let finish!: (answer: WrappedAnswer) => void;
    mockWrapped.mockImplementation(
      () => new Promise<WrappedAnswer>((resolve) => (finish = resolve)),
    );
    await startSearch("John Smith");
    expect(mockWrapped).toHaveBeenCalledWith("John Smith", thisYear, undefined);

    expect(yearPill(lastYear).props.disabled).toBe(true);
    act(() => {
      yearPill(lastYear).props.onPress();
    });
    await act(async () => {
      finish(athleteAnswer("John Smith"));
    });

    expect(tree.root.findAllByType(FlatList)).toHaveLength(1);
    expect(texts()).toContain(`BEST OF ${thisYear}`);
    expect(texts()).not.toContain(`BEST OF ${lastYear}`);
    expect(texts()).toContain(`YOUR ${thisYear} JOURNEY`);
  });
});

describe("WeightliftingWrappedScreen tap to advance", () => {
  async function openWrapped() {
    wrappedAnswers(athleteAnswer("John Smith"));
    await submit("John Smith");
  }

  function selectedDot(): string | undefined {
    return tree.root
      .findAll(
        (n) =>
          typeof n.props.accessibilityLabel === "string" &&
          n.props.accessibilityLabel.startsWith("Slide ") &&
          n.props.accessibilityState?.selected === true,
      )
      .map((n) => n.props.accessibilityLabel as string)[0];
  }

  function tapSlide(index: number, pageX: number, locationX: number) {
    const slides = tree.root.findAll(
      (n) =>
        typeof n.props.onPress === "function" &&
        StyleSheet.flatten(n.props.style)?.paddingLeft === 24,
    );
    act(() => {
      itemAt(slides, index).props.onPress({ nativeEvent: { pageX, locationX } });
    });
  }

  it("shows a single total and keeps sharing reachable without individual lifts", async () => {
    wrappedAnswers(athleteAnswer("John Smith", wrappedStats({
      totalWeightLifted: 0,
      bestSnatch: 0,
      bestCleanJerk: 0,
      attemptsTaken: 0,
      makePercentage: 0,
      longestMakeStreak: 0,
      favoriteAttempt: null,
    })));
    await submit("John Smith");
    expect(selectedDot()).toBe("Slide 1 of 4");
    expect(texts()).toContain("Meet Total");
    expect(texts()).not.toContain("Clean & Jerk");
    expect(texts()).not.toContain("Make Rate");
    expect(texts()).not.toContain("Your Lifting Style");
    expect(texts()).not.toContain("Weight Lifted");
    expect(texts()).toContain("1 meet");
    const pager = tree.root.findByType(FlatList).instance as FlatList;
    jest.spyOn(pager, "scrollToIndex").mockImplementation(() => {});
    pickShown("Slide 4 of 4");
    expect(texts()).toContain("Share Your Wrapped");
    pickShown("Close Wrapped");
    expect(input().props.value).toBe("John Smith");
  });

  it("keeps a recorded zero make rate distinct from a missing one", async () => {
    wrappedAnswers(athleteAnswer("John Smith", wrappedStats({
      totalWeightLifted: 0, bestSnatch: 0, bestCleanJerk: 0, bestTotal: 0, averageTotal: 0,
      topMeet: null, attemptsTaken: 3, makePercentage: 0, longestMakeStreak: 0, favoriteAttempt: null,
    })));
    await submit("John Smith");
    expect(texts()).toEqual(expect.arrayContaining(["Make Rate", "0.0%", "3 recorded attempts"]));
    expect(texts()).not.toContain("Weight Lifted");
    expect(texts()).not.toContain("Your Lifting Style");
  });

  it("lands on the final weight immediately with reduced motion", async () => {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValueOnce(true);
    await openWrapped();
    const pager = tree.root.findByType(FlatList).instance as FlatList;
    const scroll = jest.spyOn(pager, "scrollToIndex").mockImplementation(() => {});
    tapSlide(0, 400, 20);
    expect(scroll).toHaveBeenCalledWith({ index: 1, animated: false });
    expect(texts()).toContain("1,185kg");
  });

  it("keeps a motion setting changed while the first one was still being read", async () => {
    const first = deferred<boolean>();
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockReturnValueOnce(first.promise);
    const listen = jest.spyOn(AccessibilityInfo, "addEventListener");
    await openWrapped();
    const changed = itemAt(listen.mock.calls, -1)[1] as (enabled: boolean) => void;
    act(() => changed(true));
    first.resolve(false);
    await flushEffects();
    const pager = tree.root.findByType(FlatList).instance as FlatList;
    const scroll = jest.spyOn(pager, "scrollToIndex").mockImplementation(() => {});
    tapSlide(0, 400, 20);
    expect(scroll).toHaveBeenCalledWith({ index: 1, animated: false });
    listen.mockRestore();
  });

  it("reads the tap's screen position, not its position inside the touched element", async () => {
    await openWrapped();
    const pager = tree.root.findByType(FlatList).instance as FlatList;
    jest.spyOn(pager, "scrollToIndex").mockImplementation(() => {});
    expect(selectedDot()).toBe("Slide 1 of 7");

    tapSlide(0, 400, 20);
    expect(selectedDot()).toBe("Slide 2 of 7");

    tapSlide(1, 233, 5);
    expect(selectedDot()).toBe("Slide 2 of 7");

    tapSlide(1, 40, 300);
    expect(selectedDot()).toBe("Slide 1 of 7");
  });
});
