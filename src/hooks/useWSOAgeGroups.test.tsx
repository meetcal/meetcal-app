import { act } from "react-test-renderer";

import { useWSOAgeGroups } from "./useWSOAgeGroups";
import { flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

jest.mock("@/lib/database/fetch-wso-records", () => ({
  ageGroupsOfWso: (wso: string) =>
    jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockFetch(wso)),
}));

const mockFetch = jest.fn<Promise<string[]>, [string]>();

describe("useWSOAgeGroups", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("loads the current WSO's full, sorted age-group list", async () => {
    mockFetch.mockResolvedValue(["Senior", "Masters 35", "Junior", "Youth"]);
    const hook = renderHook(() => useWSOAgeGroups("Carolina"));
    await flushEffects();

    expect(mockFetch).toHaveBeenCalledWith("Carolina");
    expect(hook.current.ageGroupsByWSO.Carolina).toEqual([
      "Youth",
      "Junior",
      "Senior",
      "Masters 35",
    ]);
  });

  it("fetches a WSO once, however often it is requested", async () => {
    mockFetch.mockResolvedValue(["Senior"]);
    const hook = renderHook(() => useWSOAgeGroups("Carolina"));
    act(() => {
      hook.current.requestAgeGroups("Carolina");
      hook.current.requestAgeGroups("Florida");
      hook.current.requestAgeGroups("Florida");
    });
    await flushEffects();
    hook.rerender(() => useWSOAgeGroups("Florida"));
    await flushEffects();

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(Object.keys(hook.current.ageGroupsByWSO).sort()).toEqual(["Carolina", "Florida"]);
  });
});
