import { decodePersistedTag, encodePersistedTag, runningBundleIdentity } from "@/lib/database/persisted-tag";

describe("persisted tag encoding", () => {

  it("stores nothing for an empty tag and reads nothing from a malformed one", () => {
    expect(encodePersistedTag(null, "b")).toBeUndefined();
    expect(encodePersistedTag("", "b")).toBeUndefined();
    expect(decodePersistedTag("no-separator", "b")).toBeNull();
    expect(decodePersistedTag(undefined, "b")).toBeNull();
    expect(decodePersistedTag(`b\u0000`, "b")).toBeNull();
  });
});

it("names the running bundle by its update and native build", () => {
  expect(runningBundleIdentity()).toMatch(/^.+:.*:.*$/);
  expect(decodePersistedTag(encodePersistedTag('"t"'))).toBe('"t"');
});
