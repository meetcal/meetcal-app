import { act } from "react-test-renderer";

import { fetchWSOAgeGroups } from "@/lib/database/fetch-wso-records";
import { useWSOAgeGroups } from "./useWSOAgeGroups";
import { flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

jest.mock("@/lib/database/fetch-wso-records", () => ({
  fetchWSOAgeGroups: jest.fn(),
}));

const mockFetch = jest.mocked(fetchWSOAgeGroups);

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

  it("does not request anything for no WSO", async () => {
    const hook = renderHook(() => useWSOAgeGroups(""));
    await flushEffects();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(hook.current.ageGroupsByWSO).toEqual({});
  });

  it("leaves a failed WSO unloaded and retries it on the next request", async () => {
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    mockFetch.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(["Senior", "Junior"]);
    const hook = renderHook(() => useWSOAgeGroups("Carolina"));
    await flushEffects();
    expect(hook.current.ageGroupsByWSO.Carolina).toBeUndefined();

    act(() => hook.current.requestAgeGroups("Carolina"));
    await flushEffects();
    expect(hook.current.ageGroupsByWSO.Carolina).toEqual(["Junior", "Senior"]);
    errorLog.mockRestore();
  });
});
