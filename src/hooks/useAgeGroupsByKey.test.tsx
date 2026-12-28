import { act } from "react-test-renderer";

import { useAgeGroupsByKey } from "./useAgeGroupsByKey";
import { attempting } from "@/lib/effects";
import { flushEffects } from "@/test-support/async";
import { renderHook } from "@/test-support/render";

const fetchAgeGroups = jest.fn<Promise<string[]>, [string]>();
const ageGroupsOf = (key: string) => attempting(() => fetchAgeGroups(key));

describe("useAgeGroupsByKey", () => {
  let error: jest.SpyInstance;

  beforeEach(() => {
    fetchAgeGroups.mockReset();
    error = jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    error.mockRestore();
  });

  it("requests nothing until a key is asked for when there is no current key", async () => {
    const hook = renderHook(() => useAgeGroupsByKey(ageGroupsOf, ""));
    await flushEffects();

    expect(fetchAgeGroups).not.toHaveBeenCalled();
    expect(hook.current.ageGroupsByKey).toEqual({});
  });

  it("fetches a federation again after its first fetch fails, and then only once", async () => {
    fetchAgeGroups.mockRejectedValueOnce(new Error("offline"));
    fetchAgeGroups.mockResolvedValue(["Senior", "Youth", "Junior"]);
    const hook = renderHook(() => useAgeGroupsByKey(ageGroupsOf, ""));

    act(() => hook.current.requestAgeGroups("IWF"));
    await flushEffects();
    expect(hook.current.ageGroupsByKey.IWF).toBeUndefined();

    act(() => hook.current.requestAgeGroups("IWF"));
    await flushEffects();
    act(() => hook.current.requestAgeGroups("IWF"));
    await flushEffects();

    expect(fetchAgeGroups).toHaveBeenCalledTimes(2);
    expect(hook.current.ageGroupsByKey.IWF).toEqual(["Youth", "Junior", "Senior"]);
  });
});
