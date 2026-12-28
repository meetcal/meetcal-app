import { act } from "react-test-renderer";

import { useWrappedSearch } from "@/hooks/useWrappedSearch";
import type { ApiWrappedAnswer } from "@/lib/api/wrapped-api";
import { showToast } from "@/lib/toast";
import { deferred, flushEffects, type Deferred } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

let mockIsOffline = false;
const mockAnswer = jest.fn<Promise<ApiWrappedAnswer>, [string]>();
jest.mock("@/lib/api/wrapped-api", () => ({
  wrappedAnswer: (name: string) =>
    jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockAnswer(name)),
}));
jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/hooks/useIsOffline", () => ({ useIsOffline: () => ({ isOffline: mockIsOffline }) }));
jest.mock("@/hooks/useNameSearch", () => ({
  useNameSearch: () => ({ status: "idle", names: [], onQueryChange: jest.fn(), cancelSearch: jest.fn() }),
}));

const typedIn = (name: string) => {
  const hook = renderHook(() => useWrappedSearch());
  act(() => hook.current.onSearchTextChange(name));
  return hook;
};

let answers: Deferred<ApiWrappedAnswer>[];

beforeEach(() => {
  jest.clearAllMocks();
  mockIsOffline = false;
  answers = [];
  mockAnswer.mockImplementation(() => {
    const answer = deferred<ApiWrappedAnswer>();
    answers.push(answer);
    return answer.promise;
  });
});

it("asks once however often Search is tapped, and again after the answer", async () => {
  const hook = typedIn("Jane Doe");
  act(() => hook.current.searchAthlete());
  act(() => hook.current.searchAthlete());
  await flushEffects();
  expect(mockAnswer.mock.calls).toEqual([["Jane Doe"]]);
  expect(hook.current.loading).toBe(true);

  answers[0]?.resolve({ kind: "none", suggestions: [] });
  await flushEffects();
  expect(hook.current.loading).toBe(false);
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: "info" }));

  act(() => hook.current.searchAthlete());
  await flushEffects();
  expect(mockAnswer).toHaveBeenCalledTimes(2);
});

it("searches for the new name when the text changes during a search, and drops the old answer", async () => {
  const hook = typedIn("Jane Doe");
  act(() => hook.current.searchAthlete());
  await flushEffects();
  act(() => hook.current.onSearchTextChange("John Doe"));
  expect(hook.current.loading).toBe(false);
  await flushEffects();

  act(() => hook.current.searchAthlete());
  await flushEffects();
  expect(mockAnswer.mock.calls).toEqual([["Jane Doe"], ["John Doe"]]);
  answers[0]?.resolve({ kind: "none", suggestions: [] });
  await flushEffects();
  expect(showToast).not.toHaveBeenCalled();
  expect(hook.current.loading).toBe(true);
});

it("asks for a name when there is none, and for nothing offline", async () => {
  const hook = typedIn("  ");
  act(() => hook.current.searchAthlete());
  expect(showToast).toHaveBeenCalledWith({ type: "error", message: "Please enter an athlete name" });

  mockIsOffline = true;
  const offline = typedIn("Jane Doe");
  act(() => offline.current.searchAthlete());
  await flushEffects();
  expect(mockAnswer).not.toHaveBeenCalled();
});
