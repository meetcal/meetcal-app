import AsyncStorage from "@react-native-async-storage/async-storage";
import * as StoreReview from "expo-store-review";
import { act } from "react-test-renderer";

import { REVIEW_COUNT_KEY, REVIEW_PROMPTED_KEY } from "@/lib/review-prompt";
import { useFilterApplyReviewPrompt } from "./useFilterApplyReviewPrompt";
import { flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

jest.mock("expo-store-review", () => ({
  isAvailableAsync: jest.fn(async () => true),
  requestReview: jest.fn(async () => {}),
}));

describe("useFilterApplyReviewPrompt", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it("continues the stored count and asks once at the next threshold", async () => {
    await AsyncStorage.setItem(REVIEW_COUNT_KEY, "3");
    const track = renderHook(useFilterApplyReviewPrompt);
    await flushEffects();

    act(() => track.current());
    await flushEffects();
    expect(StoreReview.requestReview).not.toHaveBeenCalled();

    act(() => track.current());
    await flushEffects();
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(REVIEW_COUNT_KEY)).toBe("5");
    expect(await AsyncStorage.getItem(REVIEW_PROMPTED_KEY)).toBe("[5]");
  });

  it("does not ask again at a threshold it already asked at", async () => {
    await AsyncStorage.setItem(REVIEW_COUNT_KEY, "4");
    await AsyncStorage.setItem(REVIEW_PROMPTED_KEY, "[5]");
    const track = renderHook(useFilterApplyReviewPrompt);
    await flushEffects();
    act(() => track.current());
    await flushEffects();
    expect(StoreReview.requestReview).not.toHaveBeenCalled();
  });

  it("does not record a prompt the store could not show", async () => {
    await AsyncStorage.setItem(REVIEW_COUNT_KEY, "4");
    jest.mocked(StoreReview.isAvailableAsync).mockResolvedValueOnce(false);
    const track = renderHook(useFilterApplyReviewPrompt);
    await flushEffects();
    act(() => track.current());
    await flushEffects();
    expect(await AsyncStorage.getItem(REVIEW_COUNT_KEY)).toBe("5");
    expect(await AsyncStorage.getItem(REVIEW_PROMPTED_KEY)).toBeNull();
  });
});
